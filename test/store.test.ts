import { describe, it, expect, vi } from 'vitest';
import { store, SYNCED } from '../src/store';
import { mergeEntry, mergeAll, sameEntry } from '../src/merge';

describe('store', () => {
  it('reads and writes localStorage and keeps a modification time per key', () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    store.set('hydro.speed', '4');
    expect(localStorage.getItem('hydro.speed')).toBe('4'); expect(store.get('hydro.speed')).toBe('4');
    expect(store.snapshot()['hydro.speed']).toEqual({ value: '4', updatedAt: 1000 });
    vi.setSystemTime(2000); store.remove('hydro.speed');
    expect(store.get('hydro.speed')).toBeNull();
    expect(store.snapshot()['hydro.speed']).toEqual({ value: null, updatedAt: 2000 });     // tombstone
    vi.useRealTimers();
  });
  it('a second edit in the same millisecond still counts as newer', () => {
    vi.useFakeTimers(); vi.setSystemTime(5000);
    store.set('hydro.speed', '1'); store.set('hydro.speed', '2');
    expect(store.snapshot()['hydro.speed']).toEqual({ value: '2', updatedAt: 5001 });
    vi.useRealTimers();
  });
  it('only syncs hydro.* keys with sane names, never its own bookkeeping', () => {
    expect(SYNCED('hydro.progress')).toBe(true); expect(SYNCED('hydro.board.-1')).toBe(true);
    expect(SYNCED('hydro.meta')).toBe(false); expect(SYNCED('other.key')).toBe(false); expect(SYNCED('hydro.' + 'x'.repeat(65))).toBe(false);
    localStorage.setItem('unrelated', '1'); store.set('unrelated', 'x');
    expect(Object.keys(store.snapshot())).not.toContain('unrelated');
    expect(JSON.parse(localStorage.getItem('hydro.meta') ?? '{}').unrelated).toBeUndefined();
  });
  it('tells listeners about local edits until they unsubscribe', () => {
    const seen: string[] = []; const off = store.onChange((k, e) => seen.push(`${k}=${e.value}`));
    store.set('hydro.draft', '{}'); store.remove('hydro.draft'); off(); store.set('hydro.draft', 'z');
    expect(seen).toEqual(['hydro.draft={}', 'hydro.draft=null']);
  });
  it('apply() writes server data without announcing it as an edit', () => {
    const seen: string[] = []; const off = store.onChange(k => seen.push(k));
    store.apply('hydro.progress', { value: '{"a":1}', updatedAt: 55 });
    store.apply('hydro.progress', { value: null, updatedAt: 66 });
    store.apply('not.synced', { value: 'x', updatedAt: 1 });
    off();
    expect(seen).toEqual([]); expect(localStorage.getItem('not.synced')).toBeNull();
    expect(store.snapshot()['hydro.progress']).toEqual({ value: null, updatedAt: 66 });
  });
  it('survives a full or broken localStorage', () => {
    const orig = localStorage.setItem; const seen: string[] = []; const off = store.onChange(k => seen.push(k));
    localStorage.setItem = () => { throw new Error('quota'); };
    expect(() => store.set('hydro.speed', '2')).not.toThrow();
    store.apply('hydro.speed', { value: '2', updatedAt: 3 });
    localStorage.setItem = orig; off();
    expect(seen).toEqual([]);                                      // a failed write is not announced
    localStorage.setItem('hydro.meta', '{broken'); expect(store.snapshot()).toBeTypeOf('object');
    store.set('hydro.speed', '1'); expect(store.snapshot()['hydro.speed'].value).toBe('1');
    localStorage.setItem = () => { throw new Error('quota'); };
    store.set('hydro.speed', '8');                                  // meta cannot be written either
    localStorage.setItem = orig;
  });
  it('clearSynced forgets every synced key but nothing else', () => {
    store.set('hydro.progress', '{}'); store.set('hydro.board.3', '{}'); localStorage.setItem('keep', '1');
    store.clearSynced();
    expect(Object.keys(store.snapshot())).toEqual([]); expect(localStorage.getItem('keep')).toBe('1'); expect(localStorage.getItem('hydro.meta')).toBeNull();
  });
});

describe('merge', () => {
  const e = (v: unknown, t: number) => ({ value: v === null ? null : JSON.stringify(v), updatedAt: t });
  it('takes whichever side exists, then the newer side, with deletions winning if newer', () => {
    expect(mergeEntry('hydro.x', undefined, undefined)).toBeUndefined();
    expect(mergeEntry('hydro.x', e(1, 1), undefined)).toEqual(e(1, 1));
    expect(mergeEntry('hydro.x', undefined, e(2, 2))).toEqual(e(2, 2));
    expect(mergeEntry('hydro.x', e(1, 5), e(2, 3))).toEqual(e(1, 5));
    expect(mergeEntry('hydro.x', e(1, 3), e(2, 5))).toEqual(e(2, 5));
    expect(mergeEntry('hydro.x', e(1, 3), e(null, 5))).toEqual(e(null, 5));
    expect(mergeEntry('hydro.x', e(1, 3), e(2, 3))).toEqual(e(1, 3));             // tie: first argument
  });
  it('combines progress from two devices: best stars, every level seen, never unlockAll', () => {
    const a = e({ stars: { 1: 3, 2: 1 }, seen: [1, 2], unlockAll: true }, 10), b = e({ stars: { 2: 3, 3: 2 }, seen: [2, 3] }, 20);
    const m = mergeEntry('hydro.progress', a, b)!;
    expect(JSON.parse(m.value!)).toEqual({ stars: { 1: 3, 2: 3, 3: 2 }, seen: [1, 2, 3], unlockAll: false });
    expect(m.updatedAt).toBe(20);
    expect(JSON.parse(mergeEntry('hydro.progress', e({}, 1), e({}, 2))!.value!)).toEqual({ stars: {}, seen: [], unlockAll: false });
    expect(mergeEntry('hydro.progress', { value: 'oops', updatedAt: 9 }, e({ stars: {} }, 1))!.value).toBe('oops');    // unreadable: fall back to newest
    expect(mergeEntry('hydro.progress', e(null, 9), e({ stars: {} }, 1))!.value).toBeNull();
  });
  it('unions custom challenges by id, newer side winning a clash', () => {
    const a = e([{ id: 1, title: 'old' }, { id: 2, title: 'two' }], 10), b = e([{ id: 1, title: 'new' }, { id: 3, title: 'three' }], 20);
    const m = JSON.parse(mergeEntry('hydro.custom', a, b)!.value!);
    expect(m.map((x: { id: number; title: string }) => `${x.id}:${x.title}`).sort()).toEqual(['1:new', '2:two', '3:three']);
    const m2 = JSON.parse(mergeEntry('hydro.custom', b, a)!.value!);
    expect(m2.find((x: { id: number }) => x.id === 1).title).toBe('new');
    expect(mergeEntry('hydro.custom', { value: '{x', updatedAt: 1 }, e([], 5))!.updatedAt).toBe(5);
    expect(mergeEntry('hydro.custom', e({}, 1), e([], 5))!.updatedAt).toBe(5);
    expect(JSON.parse(mergeEntry('hydro.custom', e([], 2), e([{ id: 1 }], 1))!.value!)).toEqual([{ id: 1 }]);
    expect(JSON.parse(mergeEntry('hydro.custom', e([{ id: 1 }], 2), { value: '[null', updatedAt: 1 })!.value!)).toEqual([{ id: 1 }]);
  });
  it('merges whole snapshots and compares entries', () => {
    const m = mergeAll({ 'hydro.a': e(1, 1), 'hydro.b': e(2, 9) }, { 'hydro.b': e(3, 5), 'hydro.c': e(4, 2) });
    expect(Object.keys(m).sort()).toEqual(['hydro.a', 'hydro.b', 'hydro.c']); expect(m['hydro.b']).toEqual(e(2, 9));
    expect(sameEntry(e(1, 1), e(1, 1))).toBe(true); expect(sameEntry(e(1, 1), e(1, 2))).toBe(false); expect(sameEntry(undefined, e(1, 1))).toBe(false);
  });
});

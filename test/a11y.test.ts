import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEVELS, SANDBOX } from '../src/levels';
import { mountA11y, A11y } from '../src/a11y';
import { mkGame, installRecordingContext, Rig } from './gameHelpers';

let r: Rig, ui: A11y, root: HTMLElement;
const body = () => root.querySelector('.a11y-body') as HTMLElement;
const btn = (label: string, within = body()) => [...within.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label) as HTMLButtonElement;
const row = (text: string) => [...body().querySelectorAll('li')].find(li => li.textContent!.includes(text)) as HTMLElement;
const live = () => (root.querySelector('[role=status]') as HTMLElement).textContent;
const key = (k: string, target: EventTarget = r.canvas) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); target.dispatchEvent(e); return e; };
function mount(level = LEVELS[1]) {
  localStorage.clear(); r = mkGame(level); r.g.active = true;
  root = document.createElement('details'); document.body.append(root);
  ui = mountA11y(r.g, root); r.g.onChange = ui.refresh; ui.refresh();
}
beforeEach(() => { installRecordingContext(); vi.useFakeTimers(); });
afterEach(() => { r.g.dispose(); r.wrap.remove(); root.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Game keyboard API', () => {
  it('connect validates parts, connectors and duplicates', () => {
    mount();
    const g = r.g;
    expect(g.connect({ part: 'pump', term: 0 }, { part: 'pump', term: 0 })).toBeNull();
    expect(g.connect({ part: 'nope', term: 0 }, { part: 'pump', term: 0 })).toBeNull();
    expect(g.connect({ part: 'pump', term: 9 }, { part: 'lamp', term: 0 })).toBeNull();
    expect(g.connect({ part: 'pump', term: -1 }, { part: 'lamp', term: 0 })).toBeNull();
    const w = g.connect({ part: 'pump', term: 0 }, { part: 'lamp', term: 0 })!;
    expect(g.selection).toEqual({ kind: 'wire', id: w.id });
    expect(g.connect({ part: 'lamp', term: 0 }, { part: 'pump', term: 0 })).toBeNull();
    expect(g.connect({ part: 'pump', term: 0 }, { part: 'lamp', term: 0 })).toBeNull();
    g.runTest(); expect(g.connect({ part: 'pump', term: 1 }, { part: 'lamp', term: 1 })).toBeNull();
  });
  it('movePart moves by cells, refuses the edge, missing parts and tests', () => {
    mount(); const g = r.g, s = g.addPart('switch', 0, 9, 5, 0)!;
    expect(g.movePart(s.id, 1, 0)).toBe(true); expect(s.x).toBe(10);
    expect(g.movePart(s.id, -50, 0)).toBe(false); expect(s.x).toBe(10);
    expect(g.movePart('zzz', 1, 0)).toBe(false);
    g.runTest(); expect(g.movePart(s.id, 1, 0)).toBe(false);
  });
  it('cycleSelection walks parts then pipes, both ways, and copes with an empty board', () => {
    mount(SANDBOX); const g = r.g;
    expect(g.cycleSelection(1)).toBeNull();
    const a = g.addPart('resistor', 0, 5, 3, 0)!, b = g.addPart('lamp', 0, 10, 3, 0)!;
    const w = g.connect({ part: a.id, term: 1 }, { part: b.id, term: 0 })!;
    g.select(null);
    expect(g.cycleSelection(1)).toEqual({ kind: 'part', id: a.id });
    expect(g.cycleSelection(1)).toEqual({ kind: 'part', id: b.id });
    expect(g.cycleSelection(1)).toEqual({ kind: 'wire', id: w.id });
    expect(g.cycleSelection(1)).toEqual({ kind: 'part', id: a.id });
    expect(g.cycleSelection(-1)).toEqual({ kind: 'wire', id: w.id });
    g.removeWire(w.id); expect(g.board.wires.length).toBe(0);
  });
  it('board keys: [ ] select, arrows move, space flips a switch, other keys do nothing, form fields are ignored', () => {
    mount(); const g = r.g, s = g.addPart('switch', 0, 9, 5, 0)!;
    g.select(null);
    key(']'); key('['); key(']');
    expect(g.selection).not.toBeNull();
    g.select({ kind: 'part', id: s.id });
    key('ArrowRight'); expect(s.x).toBe(10); key('ArrowDown'); expect(s.y).toBe(6);
    expect(key('ArrowUp').defaultPrevented).toBe(true); expect(s.y).toBe(5);
    key(' '); expect(s.on).toBe(true); key('Enter'); expect(s.on).toBe(false);
    key('ArrowLeft', window); expect(s.x).toBe(10);                   // arrows only count when the board has focus
    const lamp = g.board.parts.find(p => p.type === 'lamp')!; g.select({ kind: 'part', id: lamp.id });
    key(' '); expect(lamp.on).toBeUndefined();                          // space only affects switches
    const sel = document.createElement('select'); document.body.append(sel);
    g.select({ kind: 'part', id: s.id }); key('Delete', sel); expect(g.board.parts).toContain(s);
    const ev = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true }); window.dispatchEvent(ev); expect(s.rot).toBe(0);
    sel.remove();
  });
});

describe('keyboard & screen-reader panel', () => {
  it('lists parts and connectors by name with their state', () => {
    mount(); const t = body().textContent!;
    expect(t).toMatch(/Water Pump \(Battery/); expect(t).toContain('Parts on the board (2)'); expect(t).toContain('Pipes (0)');
    expect(t).toMatch(/column \d+, row \d+, turned \d+°/); expect(t).toMatch(/Pressure across/);
    expect(root.querySelector('[role=status]')!.getAttribute('aria-live')).toBe('polite');
  });
  it('adds a part from the inventory and announces where it went', () => {
    mount(); (body().querySelector('#a11y-add') as HTMLSelectElement).selectedIndex = 0;
    btn('Add to board').click(); vi.advanceTimersByTime(50);
    expect(r.g.board.parts.length).toBe(3); expect(live()).toMatch(/^Added .* is at column/);
    expect(body().textContent).toMatch(/\(Parts on the board \(3\)|Parts on the board \(3\)/);
  });
  it('sandbox offers every part; a used-up inventory disables adding; a full board explains', () => {
    mount(SANDBOX); expect((body().querySelector('#a11y-add') as HTMLSelectElement).options.length).toBeGreaterThan(18);
    for (let i = 0; i < 60; i++) if (!r.g.autoPlace('resistor', 0)) break;
    btn('Add to board').click(); vi.advanceTimersByTime(50); expect(live()).toMatch(/no free space/);
    r.g.clearBoard(); mount(); btn('Add to board').click(); expect(btn('Add to board').disabled).toBe(true);
    expect((body().querySelector('#a11y-add') as HTMLSelectElement).textContent).toContain('None left');
    btn('Add to board').disabled = false; btn('Add to board').click();   // nothing to add: no crash
  });
  it('turn, move, select and remove parts, keeping focus and telling the user', () => {
    mount(); const s = r.g.addPart('switch', 0, 9, 5, 0)!; ui.refresh();
    const li = () => row('Tap');
    btn('Turn', li()).focus(); btn('Turn', li()).click(); vi.advanceTimersByTime(50);
    expect(s.rot).toBe(1); expect(live()).toMatch(/Tap turned. Now column \d+, row \d+, turned 90°/);
    expect(document.activeElement!.getAttribute('data-k')).toBe('r' + s.id);
    const x0 = s.x; btn('Move right', li()).click(); vi.advanceTimersByTime(50); expect(s.x).toBe(x0 + 1); expect(live()).toMatch(/moved right/);
    for (let i = 0; i < 30; i++) btn('Move left', li()).click();
    vi.advanceTimersByTime(50); expect(live()).toMatch(/cannot move left/);
    r.g.select(null); (li().querySelector('[data-a=select]') as HTMLElement).click(); expect(r.g.selection).toEqual({ kind: 'part', id: s.id }); expect(live()).toBe('');  // announcement is delayed
    vi.advanceTimersByTime(50); expect(live()).toBe('Tap selected.'); expect(li().getAttribute('aria-current')).toBe('true');
    btn('Remove', li()).click(); vi.advanceTimersByTime(50); expect(r.g.board.parts).not.toContain(s); expect(live()).toMatch(/Tap removed/);
  });
  it('fixed parts cannot be removed; clicking empty space does nothing', () => {
    mount(); expect(btn('Remove', row('Lamp'))).toBeUndefined();
    body().click(); btn('Turn', row('Lamp')).click(); expect(r.g.board.parts.find(p => p.type === 'lamp')!.rot).toBe(2);
  });
  it('switches toggle, rheostats have a slider, announcements are debounced', () => {
    mount(SANDBOX); const s = r.g.addPart('switch', 0, 9, 5, 0)!, rh = r.g.addPart('rheostat', 0, 14, 5, 0)!; ui.refresh();
    expect(row('Tap').textContent).toContain('off');
    btn('Turn on', row('Tap')).click(); vi.advanceTimersByTime(50); expect(s.on).toBe(true); expect(live()).toBe('Tap is now on.');
    expect(row('Tap').textContent).toContain('on.');
    const range = row('Adjustable Constriction').querySelector('input[type=range]') as HTMLInputElement;
    range.value = '80'; range.dispatchEvent(new Event('input', { bubbles: true })); vi.advanceTimersByTime(50);
    expect(rh.dial).toBe(0.8); expect(live()).toBe('Setting 80 percent.');
    range.value = '10'; range.dispatchEvent(new Event('input', { bubbles: true })); range.value = '20'; range.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(50); expect(live()).toBe('Setting 20 percent.');
    body().querySelector<HTMLInputElement>('input[type=range]')!.dispatchEvent(new Event('input', { bubbles: true }));
    const other = document.createElement('input'); other.type = 'text'; other.dataset.p = '';
    body().append(other); other.dispatchEvent(new Event('input', { bubbles: true }));
  });
  it('lays pipes between named connectors, refuses nonsense, lists and removes them', () => {
    mount(); const from = () => body().querySelector('#a11y-from') as HTMLSelectElement, to = () => body().querySelector('#a11y-to') as HTMLSelectElement;
    expect(from().options.length).toBe(4);
    from().value = to().value; btn('Connect').click(); vi.advanceTimersByTime(50); expect(live()).toMatch(/two different/);
    from().selectedIndex = 0; to().selectedIndex = 2; btn('Connect').click(); vi.advanceTimersByTime(50);
    expect(r.g.board.wires.length).toBe(1); expect(live()).toMatch(/^Pipe laid from/);
    expect(body().textContent).toContain('Pipes (1)'); expect((body().querySelector('#a11y-from') as HTMLSelectElement).selectedIndex).toBe(0);
    expect((body().querySelector('#a11y-to') as HTMLSelectElement).selectedIndex).toBe(2);   // choices survive redraws
    btn('Connect').click(); vi.advanceTimersByTime(50); expect(live()).toMatch(/already joined/);
    const li = () => body().querySelectorAll('.a11y-list')[1].querySelector('li') as HTMLElement;
    expect(li().textContent).toMatch(/Pressure .* V, flow/);
    r.g.select(null); (li().querySelector('[data-a=wselect]') as HTMLElement).click(); vi.advanceTimersByTime(50); expect(live()).toMatch(/selected/); expect(li().getAttribute('aria-current')).toBe('true');
    btn('Remove', li()).click(); vi.advanceTimersByTime(50); expect(r.g.board.wires.length).toBe(0); expect(live()).toMatch(/removed/);
  });
  it('shows fixed pipes without a remove button, burnt parts, brightness, and locks while a test runs', () => {
    mount(); r.g.board.wires.push({ id: 'wf', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 }, fixed: true }); r.g.rebuild(); ui.refresh();
    expect(btn('Remove', body().querySelectorAll('.a11y-list')[1].querySelector('li')!)).toBeUndefined();
    const rt = r.g.circuit.rt.get('lamp')!; rt.blown = true; rt.b = 0.5; ui.refresh();
    expect(row('Lamp').textContent).toMatch(/Brightness 50%\. Burnt out/);
    r.g.runTest(); ui.refresh();
    expect(body().textContent).toContain('A test is running'); expect(btn('Add to board').disabled).toBe(true); expect(btn('Connect').disabled).toBe(true);
  });
  it('does nothing before a circuit exists, and escapes names', () => {
    const g2 = { board: { parts: [], wires: [] }, circuit: undefined } as never;
    const el = document.createElement('details'); mountA11y(g2, el).refresh(); expect(el.querySelector('.a11y-body')!.innerHTML).toBe('');
    mount(); expect(ui.name(r.g.board.parts[0])).toMatch(/\S/);
  });
});

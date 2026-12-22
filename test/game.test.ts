import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEVELS, SANDBOX, EDITOR, Level } from '../src/levels';
import { PARTS, PartInst, partBounds, termWorld, CELL, COLS, ROWS } from '../src/parts';
import { routeOf } from '../src/render';
import { Game, TestResult } from '../src/game';
import { mkGame, pe, pointer, termPx, tick, priv, connect, installRecordingContext, recorderOf, Rig } from './gameHelpers';

const L1 = LEVELS[0], L2 = LEVELS[1], L3 = LEVELS[2];
const rigs: Rig[] = [];
const mk = (level?: Level, keep = false) => { if (!keep) localStorage.clear(); const r = mkGame(level); rigs.push(r); return r; };
const saved = (id: number) => JSON.parse(localStorage.getItem('hydro.board.' + id)!);
const key = (k: string, target: EventTarget = window) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); target.dispatchEvent(e); return e; };
const px = (g: number) => g * CELL;
/** Build a level-2 board (switch + three pipes) by really dragging things. */
function solveLevel2(r: Rig) {
  const s = r.g.addPart('switch', 0, 9, 5, 0)!;
  connect(r, 'pump.0', s.id + '.0'); connect(r, s.id + '.1', 'lamp.0'); connect(r, 'pump.1', 'lamp.1');
  return s;
}
function runToEnd(r: Rig, max = 400) { let n = 0; while (r.g.test && n++ < max) tick(r.g, 1, 50); }

beforeEach(() => { installRecordingContext(); });
afterEach(() => { for (const r of rigs.splice(0)) { r.g.dispose(); r.wrap.remove(); } vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('loadLevel and persistence', () => {
  it('starts a level with its fixed parts, a fresh circuit and no result', () => {
    const r = mk(L2);
    expect(r.g.board.parts.map(p => p.id)).toEqual(['pump', 'lamp']);
    expect(r.g.board.parts[0]).not.toBe(L2.fixed[0]); // copies, not the level's objects
    expect(r.g.board.wires).toEqual([]);
    expect(r.g.circuit).toBeDefined(); expect(r.g.diag).toBeNull(); expect(r.g.failedRuns).toBe(0);
    expect(saved(2)).toMatchObject({ parts: [], wires: [], uid: 1, failedRuns: 0 });
  });

  it('restores a saved board, dropping unknown parts and pipes to missing parts', () => {
    localStorage.setItem('hydro.board.2', JSON.stringify({
      parts: [{ id: 'u7', type: 'switch', variant: 0, x: 9, y: 5, rot: 0, on: false }, { id: 'u8', type: 'bogus', variant: 0, x: 1, y: 1, rot: 0 }],
      wires: [
        { id: 'w1', a: { part: 'pump', term: 0 }, b: { part: 'u7', term: 0 } },
        { id: 'w2', a: { part: 'pump', term: 0 }, b: { part: 'u8', term: 0 } },
        { id: 'w3', a: { part: 'ghost', term: 0 }, b: { part: 'u7', term: 1 } },
      ],
      uid: 42, failedRuns: 2, fixedPos: { pump: { x: 4, y: 6, rot: 2 }, u7: { x: 0, y: 0, rot: 3 } },
    }));
    const r = mk(L2, true);
    expect(r.g.board.parts.map(p => p.id)).toEqual(['pump', 'lamp', 'u7']);
    expect(r.g.board.wires.map(w => w.id)).toEqual(['w1']);
    expect(r.g.failedRuns).toBe(2);
    expect(r.g.diag).not.toBeNull(); // failed before => hints are re-computed
    const pump = r.g.board.parts[0];
    expect([pump.x, pump.y, pump.rot]).toEqual([4, 6, 2]);
    const sw = r.g.board.parts[2]; expect([sw.x, sw.y, sw.rot]).toEqual([9, 5, 0]); // only fixed parts take fixedPos
    expect(r.g.addPart('switch', 0, 9, 9, 0)).toBeNull(); // the restored tap used up the inventory
    expect(r.g.userParts()).toHaveLength(1);
    expect(L2.fixed[0].x).toBe(3); // level definition untouched
  });

  it('uses defaults for a sparse save and survives corrupt JSON', () => {
    localStorage.setItem('hydro.board.2', JSON.stringify({ parts: [], wires: [] }));
    let r = mk(L2, true);
    expect(r.g.failedRuns).toBe(0); expect(r.g.board.parts).toHaveLength(2);
    r.g.addPart('switch', 0, 9, 5, 0);
    expect(r.g.board.parts.at(-1)!.id).toBe('u100');
    localStorage.setItem('hydro.board.2', '{not json');
    r = mk(L2, true);
    expect(r.g.board.parts).toHaveLength(2);
    localStorage.setItem('hydro.board.2', 'null');
    r = mk(L2, true); expect(r.g.board.parts).toHaveLength(2);
  });

  it('writes user parts, pipes, uid, fixed positions and failedRuns on every edit', () => {
    const r = mk(L2);
    const s = solveLevel2(r);
    const sv = saved(2);
    expect(sv.parts.map((p: PartInst) => p.id)).toEqual([s.id]);
    expect(sv.wires).toHaveLength(3);
    expect(sv.uid).toBe(5);
    expect(sv.fixedPos.pump).toEqual({ x: 3, y: 5, rot: 1 });
    expect(sv.fixedPos.lamp).toEqual({ x: 19, y: 5, rot: 1 });
  });

  it('does not throw when storage is full', () => {
    const r = mk(L2);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => r.g.addPart('switch', 0, 9, 5, 0)).not.toThrow();
    expect(r.g.userParts()).toHaveLength(1);
  });

  it('clearBoard removes player work but keeps the fixed parts', () => {
    const r = mk(L2);
    solveLevel2(r);
    r.g.result = { pass: true, results: [], blown: [], stars: 3 };
    const before = r.g.circuit;
    r.g.clearBoard();
    expect(r.g.board.parts.map(p => p.id)).toEqual(['pump', 'lamp']);
    expect(r.g.board.wires).toEqual([]);
    expect(r.g.selection).toBeNull(); expect(r.g.result).toBeNull();
    expect(saved(2).parts).toEqual([]);
    expect(r.g.circuit).not.toBe(before);
  });
});

describe('inventory, addPart, autoPlace and placeNext', () => {
  it('counts what is left in the inventory', () => {
    const r = mk(L2);
    expect(r.g.remaining('switch', 0)).toBe(1);
    expect(r.g.remaining('resistor', 0)).toBe(0);
    r.g.addPart('switch', 0, 9, 5, 0);
    expect(r.g.remaining('switch', 0)).toBe(0);
    expect(mk(SANDBOX).g.remaining('resistor', 3)).toBe(Infinity);
  });

  it('addPart sets defaults, selects the part and refuses when it cannot', () => {
    const r = mk(SANDBOX);
    const sw = r.g.addPart('switch', 0, 5, 2, 0)!;
    expect(sw.on).toBe(false); expect(r.g.selection).toEqual({ kind: 'part', id: sw.id });
    expect(r.g.addPart('button', 0, 5, 5, 0)!.on).toBe(false);
    expect(r.g.addPart('rheostat', 0, 5, 8, 0)!.dial).toBe(0.5);
    const res = r.g.addPart('resistor', 2, 5, 11, 0)!;
    expect(res.on).toBeUndefined(); expect(res.dial).toBeUndefined();
    expect(r.g.selectedPart()).toBe(res);
    expect(r.g.addPart('resistor', 0, -3, 2, 0)).toBeNull(); // off the board
    expect(r.g.addPart('resistor', 0, 22, 2, 0)).toBeNull(); // connector would be off the right edge
    expect(r.g.board.parts).toHaveLength(4);
    const l = mk(L2);
    expect(l.g.addPart('resistor', 0, 9, 5, 0)).toBeNull(); // not in the inventory
    l.g.addPart('switch', 0, 9, 5, 0);
    expect(l.g.addPart('switch', 0, 9, 9, 0)).toBeNull(); // used up
  });

  it('refuses to add parts while a test is running', () => {
    const r = mk(L2); solveLevel2(r);
    r.g.runTest();
    expect(r.g.addPart('switch', 0, 9, 9, 0)).toBeNull();
  });

  it('autoPlace finds a free spot, honours rotation and returns false when crowded', () => {
    const r = mk(SANDBOX);
    expect(r.g.autoPlace('resistor', 0)).toBe(true);
    expect(r.g.board.parts[0]).toMatchObject({ x: 7, y: 2, rot: 0 });
    expect(r.g.autoPlace('resistor', 0, 1)).toBe(true);
    const q = r.g.board.parts[1];
    expect(q.rot).toBe(1);
    const b0 = partBounds(r.g.board.parts[0]), b1 = partBounds(q);
    expect(b1.x1 <= b0.x0 || b1.x0 >= b0.x1 || b1.y1 <= b0.y0 || b1.y0 >= b0.y1).toBe(true);
    // fill every candidate spot
    const full = mk(SANDBOX);
    for (let y = 2; y <= 12; y += 3) for (let x = 7; x <= 20; x += 3) full.g.board.parts.push({ id: `b${x}_${y}`, type: 'resistor', variant: 0, x, y, rot: 0, fixed: true });
    expect(full.g.autoPlace('resistor', 0)).toBe(false);
  });

  it('autoPlace skips spots where a rotated part would hang off the board', () => {
    const r = mk(SANDBOX);
    for (let y = 2; y <= 9; y += 3) for (let x = 7; x <= 20; x += 3) r.g.board.parts.push({ id: `b${x}_${y}`, type: 'resistor', variant: 0, x, y, rot: 0, fixed: true });
    expect(r.g.autoPlace('resistor', 0, 1)).toBe(false); // bottom row: vertical part sticks out below
  });

  it('placeNext explains itself and places the next missing part', () => {
    expect(mk(L1).g.placeNext()).toMatch(/needs no extra parts/);
    const r = mk(L2);
    solveLevel2(r); r.g.runTest();
    expect(r.g.placeNext()).toMatch(/Wait for the test/);
    const q = mk(L2);
    expect(q.g.placeNext()).toBe('Placed a Tap (Toggle). Now connect it with pipes!');
    expect(q.g.userParts()[0]).toMatchObject({ type: 'switch', x: 9, y: 5, rot: 0 });
    expect(q.g.placeNext()).toMatch(/already have every part/);
  });

  it('placeNext reports a used-up inventory, falls back to autoPlace and reports crowding', () => {
    const noInv = mk({ ...L2, inventory: [] });
    expect(noInv.g.placeNext()).toMatch(/already used up/);
    // the ideal spot is occupied -> somewhere else
    const blocked = mk({ ...L2, fixed: [...L2.fixed, { id: 'blk', type: 'resistor', variant: 0, x: 9, y: 5, rot: 0, fixed: true }] });
    expect(blocked.g.placeNext()).toMatch(/^Placed a Tap/);
    expect(blocked.g.userParts()[0]).toMatchObject({ x: 7, y: 2 });
    // the ideal spot is off-board
    const off = mk({ ...L2, solution: { parts: [{ id: 's', type: 'switch', variant: 0, x: -5, y: 5, rot: 0 }], wires: [] } });
    expect(off.g.placeNext()).toMatch(/^Placed/);
    // crowded
    const blk: PartInst[] = [];
    for (let y = 2; y <= 12; y += 3) for (let x = 7; x <= 20; x += 3) blk.push({ id: `b${x}_${y}`, type: 'resistor', variant: 0, x, y, rot: 0, fixed: true });
    const crowded = mk({ ...L2, fixed: [...L2.fixed, ...blk] });
    expect(crowded.g.placeNext()).toMatch(/too crowded/);
    expect(crowded.g.userParts()).toHaveLength(0);
  });
});

describe('deleting, rotating and flipping', () => {
  it('deleteSelection removes a part and its pipes but not fixed parts', () => {
    const r = mk(L2);
    const s = solveLevel2(r);
    r.g.selection = { kind: 'part', id: 'pump' };
    r.g.deleteSelection();
    expect(r.g.board.parts.some(p => p.id === 'pump')).toBe(true);
    r.g.selection = { kind: 'part', id: 'nothing' }; r.g.deleteSelection();
    expect(r.g.board.parts).toHaveLength(3);
    r.g.selection = null; r.g.deleteSelection();
    r.g.selection = { kind: 'part', id: s.id };
    r.g.result = { pass: true, results: [], blown: [], stars: 1 };
    r.g.deleteSelection();
    expect(r.g.board.parts.map(p => p.id)).toEqual(['pump', 'lamp']);
    expect(r.g.board.wires).toHaveLength(1); // only pump.1-lamp.1 is left
    expect(r.g.selection).toBeNull(); expect(r.g.result).toBeNull();
    expect(saved(2).wires).toHaveLength(1);
  });

  it('deleteSelection removes a pipe, ignores missing or fixed pipes and does nothing during a test', () => {
    const r = mk(L2); solveLevel2(r);
    const w = r.g.board.wires[0];
    r.g.selection = { kind: 'wire', id: 'nope' }; r.g.deleteSelection();
    expect(r.g.board.wires).toHaveLength(3);
    w.fixed = true; r.g.selection = { kind: 'wire', id: w.id }; r.g.deleteSelection();
    expect(r.g.board.wires).toHaveLength(3);
    w.fixed = false; r.g.runTest(); r.g.selection = { kind: 'wire', id: w.id }; r.g.deleteSelection();
    expect(r.g.board.wires).toHaveLength(3);
    r.g.cancelTest();
    r.g.selection = { kind: 'wire', id: w.id }; r.g.deleteSelection();
    expect(r.g.board.wires.map(x => x.id)).not.toContain(w.id);
    expect(r.g.board.wires).toHaveLength(2);
  });

  it('rotating about the middle of the connectors: four turns return to the start', () => {
    const r = mk(SANDBOX);
    const p = r.g.addPart('resistor', 0, 10, 5, 0)!;
    const mid = (q: PartInst) => { const a = termWorld(q, 0), b = termWorld(q, 1); return [(a.x + b.x) / 2, (a.y + b.y) / 2]; };
    const seen: number[][] = [];
    for (let k = 1; k <= 4; k++) {
      r.g.rotateSelection();
      expect(p.rot).toBe(k % 4);
      seen.push(mid(p));
    }
    expect([p.x, p.y, p.rot]).toEqual([10, 5, 0]);
    // the middle of the connectors stays within half a cell of the original (11.5, 5) after the grid snap
    for (const m of seen) { expect(Math.abs(m[0] - 11.5)).toBeLessThanOrEqual(0.5); expect(Math.abs(m[1] - 5)).toBeLessThanOrEqual(0.5); }
    expect(saved(0).parts[0]).toMatchObject({ x: 10, y: 5, rot: 0 });
  });

  it('rotation pivot is forgotten once the part is moved', () => {
    const r = mk(SANDBOX);
    const p = r.g.addPart('resistor', 0, 10, 5, 0)!;
    r.g.rotateSelection();
    p.x += 2; // moved by something else
    const before = termWorld(p, 0);
    r.g.rotateSelection();
    expect(p.rot).toBe(2);
    expect(Math.abs(termWorld(p, 0).x - before.x)).toBeGreaterThan(0); // spun about a fresh centre
    r.g.selection = null; // and also with a different part
    const q = r.g.addPart('resistor', 0, 10, 9, 0)!;
    r.g.rotateSelection(); expect(q.rot).toBe(1);
  });

  it('keeps every connector on the board', () => {
    const r = mk(SANDBOX);
    const onBoard = (p: PartInst) => PARTS[p.type].terms.every((_, i) => { const t = termWorld(p, i); return t.x >= 0.5 && t.x <= COLS - 0.5 && t.y >= 0.5 && t.y <= ROWS - 0.5; });
    const top = r.g.addPart('resistor', 0, 20, 1, 1)!; // vertical at top-right
    r.g.rotateSelection(); r.g.rotateSelection(); r.g.rotateSelection(); r.g.rotateSelection();
    expect(onBoard(top)).toBe(true);
    const a = r.g.addPart('resistor', 0, 1, 4, 3)!;
    r.g.rotateSelection(); expect(onBoard(a)).toBe(true); // heads towards the left edge
    const b = r.g.addPart('resistor', 0, 23, 2, 1)!;
    r.g.rotateSelection(); expect(onBoard(b)).toBe(true); expect(b.x).toBe(23); // right edge
    const c = r.g.addPart('resistor', 0, 10, 12, 2)!;
    r.g.rotateSelection(); expect(onBoard(c)).toBe(true); // bottom edge
    const d = r.g.addPart('resistor', 0, 10, 10, 1)!;
    r.g.rotateSelection(); expect(onBoard(d)).toBe(true);
    const e = r.g.addPart('resistor', 0, 3, 4, 3)!;
    for (let k = 0; k < 4; k++) { r.g.rotateSelection(); expect(onBoard(e)).toBe(true); }
  });

  it('refuses to rotate during a test, with nothing or a pipe selected, or for a vanished part', () => {
    const r = mk(L2); const s = solveLevel2(r);
    r.g.selection = { kind: 'part', id: s.id };
    r.g.runTest(); r.g.selection = { kind: 'part', id: s.id };
    r.g.rotateSelection(); expect(s.rot).toBe(0);
    r.g.cancelTest();
    r.g.selection = null; r.g.rotateSelection(); expect(s.rot).toBe(0);
    r.g.selection = { kind: 'wire', id: r.g.board.wires[0].id }; r.g.rotateSelection(); expect(s.rot).toBe(0);
    r.g.selection = { kind: 'part', id: 'gone' }; r.g.rotateSelection(); expect(s.rot).toBe(0);
    r.g.selection = { kind: 'part', id: s.id }; r.g.rotateSelection(); expect(s.rot).toBe(1);
  });

  it('flipSelectedPipe toggles the bend and a dragged pipe goes back to automatic', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    const w = r.g.board.wires[0];
    expect(routeOf(r.g.board, w)[1]).toEqual({ x: 15, y: 2 });
    r.g.flipSelectedPipe();
    expect(w.flip).toBe(true); expect(routeOf(r.g.board, w)[1]).toEqual({ x: 8, y: 8 });
    expect(saved(0).wires[0].flip).toBe(true);
    r.g.flipSelectedPipe(); expect(w.flip).toBe(false);
    w.pts = [{ x: 8, y: 5 }, { x: 15, y: 5 }];
    r.g.flipSelectedPipe(); expect(w.pts).toBeUndefined();
    expect(saved(0).wires[0].pts).toBeUndefined();
    r.g.selection = { kind: 'wire', id: 'zzz' }; r.g.flipSelectedPipe();
    r.g.selection = { kind: 'part', id: a.id }; const n = r.changes(); r.g.flipSelectedPipe(); expect(r.changes()).toBe(n);
  });

  it('setDial clamps, toggle respects tests, selectedPart handles pipes', () => {
    const r = mk(SANDBOX);
    const rh = r.g.addPart('rheostat', 0, 5, 5, 0)!, sw = r.g.addPart('switch', 0, 5, 9, 0)!;
    r.g.setDial(rh.id, 3); expect(rh.dial).toBe(1);
    r.g.setDial(rh.id, -2); expect(rh.dial).toBe(0);
    r.g.setDial(rh.id, 0.25); expect(rh.dial).toBe(0.25);
    r.g.setDial('missing', 0.4);
    const n = r.changes();
    r.g.toggle(sw); expect(sw.on).toBe(true); expect(r.changes()).toBe(n + 1);
    r.g.test = {} as never; r.g.toggle(sw); expect(sw.on).toBe(true); r.g.test = null;
    r.g.selection = { kind: 'wire', id: 'x' }; expect(r.g.selectedPart()).toBeNull();
    r.g.selection = { kind: 'part', id: 'nope' }; expect(r.g.selectedPart()).toBeNull();
    r.g.selection = { kind: 'part', id: sw.id }; expect(r.g.selectedPart()).toBe(sw);
  });
});

describe('tray dragging (ghost)', () => {
  it('shows a ghost over the board, rotates it, and drops a part', () => {
    const r = mk(SANDBOX);
    expect(r.g.trayDrag('resistor', 0, -5, 100)).toBe(false);
    expect(r.g.trayDrag('resistor', 0, 100, 700)).toBe(false);
    expect(r.g.trayDrag('resistor', 0, 1000, 100)).toBe(false);
    expect(r.g.trayDrag('resistor', 0, 100, -1)).toBe(false);
    expect(priv(r.g).ghost).toBeNull();
    expect(r.g.trayDrag('resistor', 2, 300, 200)).toBe(true);
    expect(priv(r.g).ghost).toMatchObject({ type: 'resistor', variant: 2, rot: 0, ok: true });
    const g0 = priv(r.g).ghost;
    expect(g0.x).toBe(Math.round(300 / CELL - 1.5)); expect(g0.y).toBe(5);
    r.g.rotateSelection(); // rotates the ghost, not the selection
    expect(priv(r.g).ghost.rot).toBe(1);
    r.g.trayDrag('resistor', 2, 300, 200); expect(priv(r.g).ghost.rot).toBe(1); // same part type keeps rotation
    r.g.trayDrag('lamp', 0, 300, 200); expect(priv(r.g).ghost.rot).toBe(0);
    r.g.trayDrag('resistor', 2, 300, 200); r.g.rotateSelection();
    tick(r.g); // draws the ghost
    expect(r.g.trayDrop('resistor', 2)).toBe(true);
    expect(priv(r.g).ghost).toBeNull();
    expect(r.g.board.parts[0]).toMatchObject({ type: 'resistor', variant: 2, rot: 1 });
  });

  it('refuses a drop that does not fit, without a ghost, or without inventory', () => {
    const r = mk(L2);
    expect(r.g.trayDrop('switch', 0)).toBe(false);
    r.g.trayDrag('switch', 0, 3, 3); expect(priv(r.g).ghost.ok).toBe(false);
    expect(r.g.trayDrop('switch', 0)).toBe(false);
    expect(r.g.userParts()).toHaveLength(0);
    r.g.trayDrag('switch', 0, 400, 200); r.g.cancelGhost(); expect(priv(r.g).ghost).toBeNull();
    r.g.trayDrag('resistor', 0, 400, 200); expect(r.g.trayDrop('resistor', 0)).toBe(false); // not in inventory
    // scaled canvas: coordinates map through the on-screen size
    r.cfg.rectW = 480; r.cfg.rectH = 280;
    r.g.trayDrag('switch', 0, 240, 100); expect(priv(r.g).ghost.x).toBe(Math.round(480 / CELL - 1.5));
  });
});

describe('pointer: wiring pipes', () => {
  it('drags from connector to connector, creating and selecting a pipe', () => {
    const r = mk(L2);
    const pump = r.g.board.parts[0], lamp = r.g.board.parts[1];
    const A = termPx(pump, 0), B = termPx(lamp, 0);
    const p = pointer(r);
    r.g.result = { pass: false, results: [], blown: [], stars: 0 };
    p.down(A.x + 3, A.y - 2);
    expect(priv(r.g).wiring).not.toBeNull(); expect(r.g.selection).toBeNull();
    p.move(500, 300); tick(r.g); // rubber band to free space
    p.move(B.x, B.y); tick(r.g);  // snapped to a connector
    p.up(B.x, B.y);
    expect(r.g.board.wires).toHaveLength(1);
    const w = r.g.board.wires[0];
    expect(w).toMatchObject({ a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } });
    expect(r.g.selection).toEqual({ kind: 'wire', id: w.id });
    expect(r.g.result).toBeNull();
    expect(saved(2).wires).toHaveLength(1);
    expect(priv(r.g).wiring).toBeNull();
  });

  it('ignores same-connector, empty-space and duplicate targets (either direction)', () => {
    const r = mk(L2);
    const pump = r.g.board.parts[0], lamp = r.g.board.parts[1];
    const A = termPx(pump, 0), B = termPx(lamp, 0);
    const p = pointer(r);
    p.drag(A.x, A.y, A.x + 2, A.y);           // back onto itself
    p.drag(A.x, A.y, 500, 400);               // nowhere
    expect(r.g.board.wires).toHaveLength(0);
    p.drag(A.x, A.y, B.x, B.y);
    p.drag(A.x, A.y, B.x, B.y);               // same again
    p.drag(B.x, B.y, A.x, A.y);               // reversed
    expect(r.g.board.wires).toHaveLength(1);
    p.drag(A.x, A.y, termPx(lamp, 1).x, termPx(lamp, 1).y);
    expect(r.g.board.wires).toHaveLength(2);
    expect(r.g.board.wires[1].id).not.toBe(r.g.board.wires[0].id);
  });

  it('does not start a pipe during a test, and right button does nothing', () => {
    const r = mk(L2); const p = pointer(r);
    const A = termPx(r.g.board.parts[0], 0);
    p.down(A.x, A.y, { button: 2 });
    expect(priv(r.g).wiring).toBeNull(); expect(priv(r.g).drag).toBeNull();
    r.g.runTest();
    p.down(A.x, A.y); expect(priv(r.g).wiring).toBeNull();
    p.up(A.x, A.y);
  });

  it('touch gets a bigger target than a mouse', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const res = r.g.addPart('resistor', 0, 5, 2, 0)!;
    const A = termPx(res, 0), off = A.x - 20; // just left of the part's body
    p.down(off, A.y, { pointerType: 'mouse' });
    expect(priv(r.g).wiring).toBeNull(); expect(priv(r.g).drag).toBeNull();
    expect(priv(r.g).hitR).toBe(13);
    p.up(off, A.y);
    p.down(off, A.y, { pointerType: 'touch' });
    expect(priv(r.g).wiring).not.toBeNull(); expect(priv(r.g).hitR).toBe(24);
    p.up(off, A.y);
    r.cfg.rectW = 480; r.cfg.rectH = 280;
    p.down(A.x / 2, A.y / 2, { pointerType: 'touch' });
    expect(priv(r.g).hitR).toBe(48); // scaled to board pixels
  });

  it('escape cancels a pipe in progress', () => {
    const r = mk(L2); r.g.start();
    const A = termPx(r.g.board.parts[0], 0);
    pointer(r).down(A.x, A.y);
    key('Escape');
    expect(priv(r.g).wiring).toBeNull();
    pointer(r).up(termPx(r.g.board.parts[1], 0).x, termPx(r.g.board.parts[1], 0).y);
    expect(r.g.board.wires).toHaveLength(0);
  });
});

describe('pointer: parts', () => {
  it('drags a movable fixed part, snaps to the grid, saves its position, and can be rotated but not removed', () => {
    const r = mk(L2); const p = pointer(r);
    const pump = r.g.board.parts[0];
    r.g.result = { pass: false, results: [], blown: [], stars: 0 };
    p.drag(px(3), px(6.5), px(4) + 6, px(7.5));
    expect(pump).toMatchObject({ x: 4, y: 6 });
    expect(r.g.result).toBeNull();
    expect(saved(2).fixedPos.pump).toMatchObject({ x: 4, y: 6, rot: 1 });
    expect(r.g.selection).toEqual({ kind: 'part', id: 'pump' });
    r.g.rotateSelection(); expect(pump.rot).toBe(2);
    key('Delete'); // not active
    r.g.start(); key('Delete'); r.g.stop();
    r.g.deleteSelection();
    expect(r.g.board.parts).toContain(pump);
  });

  it('a drag that would put a connector off the board is refused, and a tiny wiggle is not a move', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const res = r.g.addPart('resistor', 0, 5, 5, 0)!;
    p.drag(px(6.5), px(5), px(-3), px(5));
    expect([res.x, res.y]).toEqual([5, 5]);
    const n = r.changes();
    p.drag(px(6.5), px(5), px(6.5) + 2, px(5) + 1);
    expect([res.x, res.y]).toEqual([5, 5]);
    expect(r.changes()).toBeGreaterThan(n);
    p.drag(px(6.5), px(5), px(9.5), px(6));
    expect([res.x, res.y]).toEqual([8, 6]);
    // goes out and back to the original place: no rebuild needed
    const c = r.g.circuit;
    p.down(px(9.5), px(6)); p.move(px(12), px(8)); p.move(px(9.5), px(6)); p.up(px(9.5), px(6));
    expect(r.g.circuit).toBe(c);
  });

  it('clicking a tap toggles it, dragging it does not; taps ignore clicks during a test', () => {
    const r = mk(L2); const p = pointer(r);
    const s = solveLevel2(r);
    p.down(px(10.5), px(5)); p.up(px(10.5), px(5));
    expect(s.on).toBe(true);
    p.down(px(10.5), px(5)); p.up(px(10.5), px(5));
    expect(s.on).toBe(false);
    p.drag(px(10.5), px(5), px(10.5), px(9));
    expect(s.on).toBe(false);
    r.g.runTest(); const was = s.on;
    p.down(px(10.5), px(9)); p.up(px(10.5), px(9));
    expect(s.on).toBe(was);
    p.drag(px(10.5), px(9), px(10.5), px(12)); // cannot move parts while testing
    expect(s.y).toBe(9);
  });

  it('a push button is on only while it is held', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const b = r.g.addPart('button', 0, 5, 5, 0)!;
    p.down(px(6.5), px(5));
    expect(b.on).toBe(true); expect(priv(r.g).holding).toBe(b.id);
    p.up(px(6.5), px(5));
    expect(b.on).toBe(false); expect(priv(r.g).holding).toBeNull();
    priv(r.g).holding = 'vanished'; p.down(px(15), px(10)); p.up(px(15), px(10));
    expect(priv(r.g).holding).toBeNull();
    r.g.test = {} as never; p.down(px(6.5), px(5)); expect(b.on).toBe(false); r.g.test = null; p.up(px(6.5), px(5));
  });

  it('clicking pipes and empty space changes the selection; dblclick on a pipe flips it', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    const w = r.g.board.wires[0];
    r.g.selection = null;
    p.down(px(11), px(2)); p.up(px(11), px(2));
    expect(r.g.selection).toEqual({ kind: 'wire', id: w.id });
    p.down(px(2), px(12)); p.up(px(2), px(12));
    expect(r.g.selection).toBeNull();
    const dbl = (x: number, y: number) => r.canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: x, clientY: y }));
    dbl(px(11), px(2)); expect(w.flip).toBe(true);
    dbl(px(6.5), px(2)); expect(w.flip).toBe(true); // on a part: ignored
    const sel = r.g.selection; dbl(px(2), px(12)); expect(r.g.selection).toBe(sel);
  });

  it('the context menu deletes whatever is under the pointer', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    const ctx = (x: number, y: number) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }); r.canvas.dispatchEvent(e); return e.defaultPrevented; };
    expect(ctx(px(11), px(2))).toBe(true); expect(r.g.board.wires).toHaveLength(0);
    ctx(px(2), px(12)); expect(r.g.board.parts).toHaveLength(2);
    ctx(px(5), px(2)); expect(r.g.board.parts).toHaveLength(2); // on a connector: just deselects
    ctx(px(6.5), px(2)); expect(r.g.board.parts.map(q => q.id)).toEqual([b.id]);
  });
});

describe('pointer: dragging pipe segments', () => {
  function twoResistors() {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    return { r, a, b, w: r.g.board.wires[0], p: pointer(r) };
  }

  it('an end segment gains stub bends and the pipe is saved with waypoints', () => {
    const { r, w, p } = twoResistors();
    expect(routeOf(r.g.board, w)).toEqual([{ x: 8, y: 2 }, { x: 15, y: 2 }, { x: 15, y: 8 }]);
    p.drag(px(11), px(2), px(11), px(5));
    expect(w.pts).toEqual([{ x: 8, y: 5 }, { x: 15, y: 5 }]);
    expect(routeOf(r.g.board, w)).toEqual([{ x: 8, y: 2 }, { x: 8, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 8 }]);
    expect(saved(0).wires[0].pts).toEqual([{ x: 8, y: 5 }, { x: 15, y: 5 }]);
  });

  it('a middle segment moves as a unit; vertical segments move sideways', () => {
    const { r, w, p } = twoResistors();
    p.drag(px(11), px(2), px(11), px(5));
    p.drag(px(11), px(5), px(11), px(6.2));
    expect(w.pts).toEqual([{ x: 8, y: 6 }, { x: 15, y: 6 }]);
    p.drag(px(15), px(6.4), px(17.2), px(6.4)); // last (vertical) segment
    expect(w.pts!.at(-1)!.x).toBe(17);
    expect(routeOf(r.g.board, w).at(-1)).toEqual({ x: 15, y: 8 });
    // first segment of a fresh pipe, dragged vertically-limited to the board
    p.drag(px(8) + 3, px(4), px(-5), px(4));
    expect(w.pts![0].x).toBe(0);
  });

  it('vertical-first pipes: dragging the vertical start segment sideways', () => {
    const { r, w, p } = twoResistors();
    w.flip = true; // (8,2) -> (8,8) -> (15,8)
    p.drag(px(8), px(5), px(10.1), px(5));
    expect(routeOf(r.g.board, w)).toEqual([{ x: 8, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: 15, y: 8 }]);
    p.drag(px(10), px(5), px(9000), px(5)); // clamped to the right edge of the board
    expect(routeOf(r.g.board, w)[1].x).toBe(COLS);
  });

  it('a small movement is only a click and does not change the pipe', () => {
    const { r, w, p } = twoResistors();
    const n = r.changes();
    p.drag(px(11), px(2), px(11), px(2) + 3);
    expect(w.pts).toBeUndefined();
    expect(r.g.selection).toEqual({ kind: 'wire', id: w.id });
    expect(r.changes()).toBeGreaterThan(n);
  });

  it('fixed pipes and pipes during a test cannot be dragged', () => {
    const { r, w, p } = twoResistors();
    w.fixed = true;
    p.drag(px(11), px(2), px(11), px(5)); expect(w.pts).toBeUndefined();
    w.fixed = false; r.g.test = {} as never;
    p.drag(px(11), px(2), px(11), px(5)); expect(w.pts).toBeUndefined();
    r.g.test = null;
    // a segment drag whose pipe has vanished is ignored
    priv(r.g).segDrag = { id: 'gone', route: [], k: 0, horiz: true, sx: 0, sy: 0, moved: false };
    p.move(100, 100); p.up(100, 100);
    expect(priv(r.g).segDrag).toBeNull();
  });
});

describe('keyboard and wheel', () => {
  it('shortcuts only work while the game is active, and not while typing', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!;
    key('r'); expect(a.rot).toBe(0);
    r.g.start();
    key('r'); expect(a.rot).toBe(1);
    key('R'); expect(a.rot).toBe(2);
    const input = document.createElement('input'); document.body.append(input);
    key('r', input); expect(a.rot).toBe(2);
    input.remove();
    const e = key('Backspace'); expect(e.defaultPrevented).toBe(true);
    expect(r.g.board.parts).toHaveLength(0);
    const b = r.g.addPart('resistor', 0, 5, 2, 0)!;
    key('Delete'); expect(r.g.board.parts).not.toContain(b);
    r.g.addPart('resistor', 0, 5, 2, 0);
    expect(r.g.selection).not.toBeNull();
    key('Escape'); expect(r.g.selection).toBeNull();
    key('x'); expect(r.g.board.parts).toHaveLength(1);
  });

  it('the mouse wheel over a rheostat turns its dial, elsewhere it does nothing', () => {
    const r = mk(SANDBOX);
    const rh = r.g.addPart('rheostat', 0, 5, 5, 0)!, res = r.g.addPart('resistor', 0, 5, 10, 0)!;
    const wheel = (x: number, y: number, dy: number) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY: dy }); r.canvas.dispatchEvent(e); return e.defaultPrevented; };
    expect(wheel(px(6.5), px(5), 100)).toBe(true); expect(rh.dial).toBeCloseTo(0.45);
    wheel(px(6.5), px(5), -100); wheel(px(6.5), px(5), -100); expect(rh.dial).toBeCloseTo(0.55);
    for (let k = 0; k < 30; k++) wheel(px(6.5), px(5), -100);
    expect(rh.dial).toBe(1);
    rh.dial = undefined; wheel(px(6.5), px(5), 1); expect(rh.dial).toBeCloseTo(0.45);
    expect(wheel(px(6.5), px(10), 100)).toBe(false); expect(res.dial).toBeUndefined();
    expect(wheel(px(1), px(13), 100)).toBe(false);
  });
});

describe('hover tooltips and cursor', () => {
  function bench() {
    const r = mk(SANDBOX);
    const parts: Record<string, PartInst> = {};
    const put = (type: string, x: number, y: number) => { parts[type] = r.g.addPart(type, 0, x, y, 0)!; };
    put('nmos', 5, 2); put('bjt', 11, 2); put('transformer', 17, 2); put('lamp', 5, 8); put('led', 11, 8); put('pump', 17, 8); put('switch', 5, 12); put('button', 11, 12);
    r.g.selection = null;
    return { r, parts, p: pointer(r) };
  }

  it('describes parts according to their type', () => {
    const { r, p } = bench();
    p.move(px(6.5), px(3));
    expect(r.tip.style.display).toBe('block'); expect(r.tip.innerHTML).toContain('Gate pressure');
    p.move(px(12.5), px(3)); expect(r.tip.innerHTML).toContain('Base pressure');
    p.move(px(18.5), px(3)); expect(r.tip.innerHTML).toContain('Secondary');
    p.move(px(6.5), px(8)); expect(r.tip.innerHTML).toMatch(/Water-Wheel Lamp[\s\S]*Brightness: <b>\d+%/);
    p.move(px(12.5), px(8)); expect(r.tip.innerHTML).toContain('Brightness');
    p.move(px(18.5), px(8)); expect(r.tip.innerHTML).toContain('Pressure across'); expect(r.tip.innerHTML).not.toContain('Brightness');
    expect(r.canvas.style.cursor).toBe('grab');
    p.move(px(6.5), px(12)); expect(r.canvas.style.cursor).toBe('pointer');
    p.move(px(12.5), px(12)); expect(r.canvas.style.cursor).toBe('pointer');
    p.move(px(5), px(2.4 + 0.6)); expect(r.tip.innerHTML).toContain('Connector'); expect(r.canvas.style.cursor).toBe('crosshair');
    p.move(px(0.5), px(0.5)); expect(r.tip.style.display).toBe('none'); expect(r.canvas.style.cursor).toBe('default');
  });

  it('describes pipes and sets resize cursors; flips the tooltip near the right edge', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    p.move(px(11), px(2)); expect(r.tip.innerHTML).toMatch(/Pipe[\s\S]*Pressure[\s\S]*Flow/); expect(r.canvas.style.cursor).toBe('ns-resize');
    expect(r.tip.style.left).toBe(px(11) + 16 + 'px'); expect(r.tip.style.top).toBe(px(2) + 12 + 'px');
    p.move(px(15), px(5)); expect(r.canvas.style.cursor).toBe('ew-resize');
    p.move(940, 40, {}); expect(r.tip.style.display).toBe('none');
    // over the right end of a pipe near the edge
    const c = r.g.addPart('resistor', 0, 20, 12, 0)!; r.g.addPart('resistor', 0, 20, 10, 0);
    connect(r, c.id + '.1', r.g.board.parts.at(-1)!.id + '.1');
    p.move(px(23), px(11)); expect(r.tip.style.left).toBe(px(23) - 16 - 100 + 'px');
  });

  it('pointerleave hides the tip', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    r.g.addPart('resistor', 0, 5, 2, 0); p.move(px(6.5), px(2)); expect(r.tip.style.display).toBe('block');
    r.canvas.dispatchEvent(new Event('pointerleave'));
    expect(r.tip.style.display).toBe('none'); expect(priv(r.g).pointer.inside).toBe(false);
    expect(priv(r.g).hoverUntil).toBeGreaterThan(performance.now());
  });

  it('remembers the part you hovered for a moment so its buttons stay reachable', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('resistor', 0, 10, 6, 0)!; r.g.selection = null;
    p.move(px(11), px(6), { pointerType: 'touch' });
    expect(priv(r.g).stickyId).toBeNull();
    priv(r.g).stickyId = 'vanished'; p.move(px(11), px(3)); // sticky part no longer exists
    expect(priv(r.g).hoverUntil).toBe(0);
    p.move(px(11), px(6)); expect(priv(r.g).stickyId).toBe(a.id);
    const t0 = priv(r.g).hoverUntil; expect(t0).toBeGreaterThan(performance.now());
    priv(r.g).hoverUntil = 0;
    p.move(px(11), px(4.9)); // above the part: still in the zone that includes the button strip
    expect(priv(r.g).hoverUntil).toBeGreaterThan(0);
    priv(r.g).hoverUntil = 0;
    p.move(px(11), px(2)); // too far
    expect(priv(r.g).hoverUntil).toBe(0);
  });

  it('only reads values when a part under the pointer needs them (touch has no hover memory)', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    r.g.addPart('resistor', 0, 5, 2, 0);
    p.move(px(6.5), px(2), { pointerType: 'touch' });
    expect(r.tip.innerHTML).toContain('Constriction');
  });
});

describe('overlay buttons (.pbtns)', () => {
  const vis = (b: Element) => (b as HTMLElement).style.display !== 'none';
  it('follows the selected part, above it, with rotate and remove', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 10, 6, 0)!;
    tick(r.g);
    expect(r.ov.style.display).toBe('flex');
    const b = partBounds(a);
    expect(r.ov.style.left).toBe(b.x1 * CELL + 'px');
    expect(r.ov.style.top).toBe(b.y0 * CELL - 30 - 4 + 'px');
    expect([...r.ov.children].map(vis)).toEqual([true, false, true]);
  });

  it('goes below the part when there is no room above it, and hides the remove button for fixed parts', () => {
    const r = mk(L2);
    const pump = r.g.board.parts[0]; pump.x = 3; pump.y = 1; // bounds start at y = -0.35
    r.g.selection = { kind: 'part', id: 'pump' };
    tick(r.g);
    expect(r.ov.style.top).toBe(partBounds(pump).y1 * CELL + 4 + 'px');
    expect([...r.ov.children].map(vis)).toEqual([true, false, false]);
    const s = r.g.addPart('switch', 0, 9, 1, 0)!; s.y = 1; r.g.selection = { kind: 'part', id: s.id };
    tick(r.g); expect(r.ov.style.top).toBe(partBounds(s).y1 * CELL + 4 + 'px');
  });

  it('shows the bend button for bent or dragged pipes only, and nothing for fixed or missing ones', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!, c = r.g.addPart('resistor', 0, 5, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0'); connect(r, c.id + '.1', c.id + '.0');
    const [bent, straight] = r.g.board.wires;
    r.g.selection = { kind: 'wire', id: bent.id }; tick(r.g);
    expect([...r.ov.children].map(vis)).toEqual([false, true, true]);
    expect(r.ov.style.left).toBe(15 * CELL + 22 + 'px');
    expect((r.ov.children[1] as HTMLElement).title).toBe('Change the bend');
    bent.pts = [{ x: 8, y: 5 }, { x: 15, y: 5 }]; tick(r.g);
    expect((r.ov.children[1] as HTMLElement).title).toBe('Back to the automatic route');
    bent.pts = undefined;
    r.g.selection = { kind: 'wire', id: straight.id }; straight.pts = undefined; tick(r.g);
    expect(vis(r.ov.children[1])).toBe(false);
    straight.pts = []; r.g.selection = { kind: 'wire', id: straight.id }; tick(r.g); expect(vis(r.ov.children[1])).toBe(true);
    straight.fixed = true; tick(r.g); expect(r.ov.style.display).toBe('none');
    r.g.selection = { kind: 'wire', id: 'gone' }; tick(r.g); expect(r.ov.style.display).toBe('none');
    r.g.selection = { kind: 'part', id: 'gone' }; tick(r.g); expect(r.ov.style.display).toBe('none');
  });

  it('is hidden during tests, while dragging, and while wiring', () => {
    const r = mk(L2); const s = solveLevel2(r);
    r.g.selection = { kind: 'part', id: s.id }; tick(r.g); expect(r.ov.style.display).toBe('flex');
    r.g.runTest(); r.g.selection = { kind: 'part', id: s.id }; tick(r.g); expect(r.ov.style.display).toBe('none');
    r.g.cancelTest(); tick(r.g); expect(r.ov.style.display).toBe('flex');
    const p = pointer(r);
    p.down(px(10.5), px(9)); p.move(px(10.5), px(10)); p.move(px(10.5), px(11)); tick(r.g);
    expect(r.ov.style.display).toBe('none'); p.up(px(10.5), px(11));
    const A = termPx(r.g.board.parts[0], 1);
    p.down(A.x, A.y); tick(r.g); expect(r.ov.style.display).toBe('none'); p.up(500, 500);
  });

  it('stays for a moment on the hovered part after deselecting, and while the pointer is over it', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('resistor', 0, 10, 6, 0)!;
    p.move(px(11), px(6)); r.g.selection = null; tick(r.g);
    expect(r.ov.style.display).toBe('flex'); expect(priv(r.g).ovTarget).toEqual({ kind: 'part', id: a.id });
    priv(r.g).hoverUntil = 0; tick(r.g); expect(r.ov.style.display).toBe('none');
    r.ov.dispatchEvent(new Event('pointerenter')); tick(r.g); expect(r.ov.style.display).toBe('flex');
    const before = performance.now();
    r.ov.dispatchEvent(new Event('pointerleave'));
    expect(priv(r.g).overBtns).toBe(false); expect(priv(r.g).hoverUntil).toBeGreaterThanOrEqual(before + 300);
    priv(r.g).hoverUntil = 0; tick(r.g); expect(r.ov.style.display).toBe('none');
    const e = new Event('pointerdown', { bubbles: true, cancelable: true }); const stop = vi.spyOn(e, 'stopPropagation'); r.ov.dispatchEvent(e); expect(stop).toHaveBeenCalled();
  });

  it('its buttons rotate, flip and remove the target', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('resistor', 0, 15, 8, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    const click = (i: number | null) => (i === null ? r.ov : r.ov.children[i]).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    click(0); expect(a.rot).toBe(0); // no target yet
    r.g.selection = { kind: 'part', id: a.id }; tick(r.g);
    click(null); expect(a.rot).toBe(0); // clicked between the buttons
    click(0); expect(a.rot).toBe(1);
    const w = r.g.board.wires[0];
    r.g.selection = null; r.g.selection = { kind: 'wire', id: w.id }; tick(r.g);
    click(1); expect(w.flip).toBe(true);
    r.g.selection = { kind: 'part', id: b.id }; tick(r.g);
    click(2); expect(r.g.board.parts.map(q => q.id)).toEqual([a.id]);
    expect(r.g.board.wires).toHaveLength(0);
  });
});

describe('zoom, pan and edge scrolling', () => {
  it('zooms in on the built circuit and back out', () => {
    const r = mk(L2); solveLevel2(r);
    r.g.setZoom(true);
    expect(r.g.zoomed).toBe(true); expect(r.wrap.classList.contains('zoomed')).toBe(true);
    // pump x 1.8.. to lamp 20.2 => (20.9-1.1) wide, s = 960/19.8 -> capped at 40
    const s = Math.min(40, 960 / (Math.min(COLS, 20.2 + 0.7) - Math.max(0, 1.8 - 0.7)));
    expect(r.canvas.style.width).toBe(COLS * s + 'px');
    expect(parseFloat(r.wrap.style.height)).toBeGreaterThan(0);
    expect(r.wrap.scrollLeft).toBeCloseTo(1.1 * s);
    r.g.setZoom(false);
    expect(r.g.zoomed).toBe(false); expect(r.wrap.classList.contains('zoomed')).toBe(false);
    expect(r.canvas.style.width).toBe('100%'); expect(r.wrap.style.height).toBe('');
  });

  it('zooms an empty board to the whole board and copes with a zero-width wrapper', () => {
    const r = mk(SANDBOX);
    r.cfg.wrapW = 0; Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    r.g.setZoom(true);
    expect(r.canvas.style.width).toBe(COLS * Math.max(12, Math.min(40, (400 - 28) / COLS)) + 'px');
    expect(parseFloat(r.wrap.style.height)).toBeLessThanOrEqual(ROWS * 40);
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
  });

  it('a pipe that sticks out also counts towards the zoom box, and small circuits get min height', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 10, 6, 0)!, b = r.g.addPart('resistor', 0, 15, 6, 0)!;
    connect(r, a.id + '.1', b.id + '.0');
    r.g.board.wires[0].pts = [{ x: 8, y: 0 }, { x: 15, y: 0 }];
    r.g.setZoom(true);
    expect(parseFloat(r.wrap.style.height) / parseFloat(r.canvas.style.width) * COLS).toBeGreaterThan(2);
  });

  it('dragging empty space pans a zoomed board but not a normal one', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    r.g.setZoom(true); r.wrap.scrollLeft = 100; r.wrap.scrollTop = 50;
    p.down(500, 300); p.move(450, 330);
    expect(r.wrap.scrollLeft).toBe(150); expect(r.wrap.scrollTop).toBe(20);
    p.up(450, 330); expect(priv(r.g).pan).toBeNull();
    p.move(300, 300); expect(r.wrap.scrollLeft).toBe(150);
    r.g.setZoom(false); p.down(500, 300); expect(priv(r.g).pan).toBeNull(); p.up(500, 300);
  });

  it('scrolls when a dragged pipe, part or segment nears the edge of a zoomed board', () => {
    const r = mk(L2); const p = pointer(r);
    r.g.setZoom(true);
    r.wrap.scrollLeft = 200; r.wrap.scrollTop = 200;
    const A = termPx(r.g.board.parts[0], 0);
    p.down(A.x, A.y);
    p.move(10, 300); tick(r.g); expect(r.wrap.scrollLeft).toBe(191);
    p.move(950, 300); tick(r.g); expect(r.wrap.scrollLeft).toBe(200);
    p.move(500, 10); tick(r.g); expect(r.wrap.scrollTop).toBe(191);
    p.move(500, 550); tick(r.g); expect(r.wrap.scrollTop).toBe(200);
    expect(priv(r.g).wiring.x).toBe(500);
    p.move(500, 300); tick(r.g); expect(r.wrap.scrollTop).toBe(200); // middle: no scroll
    p.up(500, 300);
    // part drag
    const sw = r.g.addPart('switch', 0, 9, 5, 0)!;
    p.down(px(10.5), px(5)); p.move(px(10.5), px(7)); p.move(px(10.5), px(8));
    p.move(5, 400); tick(r.g); expect(r.wrap.scrollLeft).toBe(191); p.up(5, 400);
    expect(sw.on).toBe(false);
    // not while idle or unzoomed
    p.move(5, 400); tick(r.g); expect(r.wrap.scrollLeft).toBe(191);
    r.g.setZoom(false); p.down(A.x, A.y); p.move(5, 400); tick(r.g); expect(r.wrap.scrollLeft).toBe(191); p.up(5, 5);
  });
});

describe('running tests', () => {
  it('a correct level-2 circuit passes with three stars and reports to onTestDone', () => {
    const r = mk(L2); solveLevel2(r);
    const done: TestResult[] = []; r.g.onTestDone = x => done.push(x);
    const prog: number[] = []; r.g.onProgress = f => prog.push(f);
    r.g.result = { pass: false, results: [], blown: [], stars: 0 };
    r.g.runTest();
    expect(r.g.test).not.toBeNull(); expect(r.g.result).toBeNull(); expect(r.g.selection).toBeNull();
    runToEnd(r);
    expect(r.g.test).toBeNull();
    expect(done).toHaveLength(1);
    expect(done[0].pass).toBe(true); expect(done[0].stars).toBe(3); expect(done[0].blown).toEqual([]);
    expect(done[0].results.map(x => x.ok)).toEqual([true, true, true]);
    expect(r.g.result).toBe(done[0]); expect(r.g.diag).toBeNull(); expect(r.g.failedRuns).toBe(0);
    expect(prog.length).toBeGreaterThan(10); expect(prog[0]).toBeGreaterThan(0); expect(prog.at(-1)).toBeLessThanOrEqual(1);
  });

  it('using more parts than the reference costs a star, earlier failures cost another', () => {
    const r = mk({ ...L2, inventory: [{ type: 'switch', variant: 0, n: 2 }, { type: 'resistor', variant: 0, n: 1 }] });
    solveLevel2(r);
    r.g.addPart('resistor', 0, 15, 11, 0);
    r.g.runTest(); runToEnd(r);
    expect(r.g.result!.pass).toBe(true); expect(r.g.result!.stars).toBe(2);
    r.g.failedRuns = 1; r.g.runTest(); runToEnd(r); expect(r.g.result!.stars).toBe(1);
  });

  it('an incomplete circuit fails, counts the failure and explains what is open', () => {
    const r = mk(L2);
    r.g.addPart('switch', 0, 9, 5, 0);
    const done: TestResult[] = []; r.g.onTestDone = x => done.push(x);
    r.g.runTest(); runToEnd(r);
    expect(done[0].pass).toBe(false); expect(done[0].stars).toBe(0);
    expect(r.g.failedRuns).toBe(1);
    expect(r.g.diag!.open.size).toBeGreaterThan(0);
    expect(saved(2).failedRuns).toBe(1); // saved straight away, so a reload cannot lose it
    expect(done[0].results.some(x => !x.ok)).toBe(true);
    // editing re-saves and keeps the diagnosis for the next try
    r.g.rebuild();
    expect(saved(2).failedRuns).toBe(1); expect(r.g.diag).not.toBeNull();
    tick(r.g); // draws warning rings for open connectors
  });

  it('burning out a part fails the test and names the culprit', () => {
    const r = mk(L3);
    r.g.board.wires.push(
      { id: 'a', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } },
      { id: 'b', a: { part: 'pump', term: 1 }, b: { part: 'lamp', term: 1 } });
    r.g.rebuild();
    r.g.runTest(); runToEnd(r);
    expect(r.g.result!.blown).toEqual(['Water-Wheel Lamp']);
    expect(r.g.result!.pass).toBe(false);
    tick(r.g); expect(recorderOf(r.canvas).texts.some(t => t.includes('Water-Wheel Lamp burnt out'))).toBe(true);
  });

  it('chooses the playback speed from the length of the test', () => {
    const long = mk({ ...L2, scenario: { duration: 20, phases: [{ at: 0 }] } }); long.g.runTest(); expect(long.g.speed).toBe(4);
    const mid = mk({ ...L2, scenario: { duration: 10, phases: [{ at: 0 }] } }); mid.g.runTest(); expect(mid.g.speed).toBe(2);
    const short = mk(L2); short.g.speed = 3; short.g.runTest(); expect(short.g.speed).toBe(3);
    short.g.cancelTest(); short.g.speed = 0; short.g.runTest(); expect(short.g.speed).toBe(1);
  });

  it('runTest does nothing in the sandbox or while a test is already running; cancelTest restores the taps', () => {
    const sb = mk(SANDBOX); sb.g.runTest(); expect(sb.g.test).toBeNull();
    sb.g.cancelTest();
    const r = mk(L2); const s = solveLevel2(r);
    s.on = true;
    r.g.runTest(); const t = r.g.test; r.g.runTest(); expect(r.g.test).toBe(t);
    tick(r.g, 10); // test sets tap to false for the first second
    expect(s.on).toBe(false);
    const n = r.changes(); r.g.cancelTest();
    expect(r.g.test).toBeNull(); expect(s.on).toBe(true); expect(r.changes()).toBe(n + 1);
    expect(r.g.failedRuns).toBe(0);
  });
});

describe('main loop and drawing', () => {
  it('start schedules frames until stop, and restarting does not double up', () => {
    const queue = new Map<number, FrameRequestCallback>(); let id = 0; const cancelled: number[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.set(++id, cb); return id; });
    vi.stubGlobal('cancelAnimationFrame', (i: number) => { cancelled.push(i); queue.delete(i); });
    const r = mk(L2);
    expect(r.g.active).toBe(false);
    r.g.start(); r.g.start();
    expect(r.g.active).toBe(true); expect(queue.size).toBe(1);
    const t0 = r.g.view.time;
    const [[i, cb]] = [...queue]; queue.delete(i);
    cb(performance.now() + 30);
    expect(r.g.view.time).toBeGreaterThan(t0); expect(queue.size).toBe(1);
    r.g.stop(); expect(r.g.active).toBe(false); expect(queue.size).toBe(0); expect(cancelled.length).toBeGreaterThan(0);
  });

  it('time per frame is capped so a background tab cannot jump the simulation', () => {
    const r = mk(SANDBOX);
    const t0 = r.g.view.time; tick(r.g, 1, 5000);
    expect(r.g.view.time - t0).toBeCloseTo(0.05);
  });

  it('draws the live diagram only when it is on screen', () => {
    const r = mk(L2); solveLevel2(r);
    const d = document.createElement('canvas'); d.width = 300; d.height = 200;
    r.g.setDiagram(d); tick(r.g);
    expect(recorderOf(d)?.calls ?? 0).toBe(0); // offsetParent is null: hidden
    Object.defineProperty(d, 'offsetParent', { get: () => document.body });
    tick(r.g); expect(recorderOf(d).calls).toBeGreaterThan(0);
    r.g.setDiagram(null);
    const calls = recorderOf(d).calls; tick(r.g); expect(recorderOf(d).calls).toBe(calls);
  });

  it('shows the testing banner with time and speed', () => {
    const r = mk(L2); solveLevel2(r); r.g.runTest(); tick(r.g, 3);
    expect(recorderOf(r.canvas).texts.some(t => /Testing… \d\.\ds \/ 3\.5s {2}· {2}×1/.test(t))).toBe(true);
  });

  it('warns about sparks and burnt-out parts only when they happen', () => {
    const r = mk(SANDBOX);
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!;
    tick(r.g);
    const texts = () => recorderOf(r.canvas).texts.join('|');
    expect(texts()).not.toContain('Spark'); expect(texts()).not.toContain('burnt');
    r.g.circuit.rt.get(a.id)!.arc = true; tick(r.g); expect(texts()).toContain('Spark!');
  });

  it('in the editor, hovering a part explains its marks; elsewhere it does not', () => {
    const r = mk(EDITOR); const lamp = r.g.addPart('lamp', 0, 12, 5, 0)!; lamp.watch = true; tick(r.g);
    const c = termPx(lamp, 0); const mid = { x: c.x + 40, y: c.y };
    pointer(r).move(mid.x, mid.y); expect(r.tip.innerHTML).toContain('Output'); expect(r.tip.innerHTML).toContain('Goal'); expect(r.tip.innerHTML).toContain('Locked');
    const p = mk(L2); pointer(p).move(px(4), px(6)); expect(p.tip.innerHTML).not.toContain('Locked');
  });

  it('draws the ghost, selection, hover, rubber band and level-editor badges', () => {
    const r = mk(EDITOR); r.g.addPart('pump', 1, 2, 7, 0); tick(r.g); expect(recorderOf(r.canvas).texts).toContain('⚡ 🔒');
    const a = r.g.addPart('resistor', 0, 5, 2, 0)!, b = r.g.addPart('lamp', 0, 12, 2, 0)!;
    a.give = true; b.watch = true;
    connect(r, a.id + '.1', b.id + '.0');
    r.g.selection = { kind: 'wire', id: r.g.board.wires[0].id };
    pointer(r).move(px(10), px(2)); // hover the pipe
    r.g.trayDrag('resistor', 0, 300, 400);
    const A = termPx(a, 0); pointer(r).down(A.x, A.y); pointer(r).move(px(13), px(2)); // rubber band onto a connector
    tick(r.g);
    const t = recorderOf(r.canvas).texts;
    expect(t).toContain('🎁'); expect(t).toContain('👁 🔒 🎯');
    pointer(r).up(px(13), px(2));
    pointer(r).move(px(6.5), px(2)); tick(r.g);
    // ordinary levels do not label parts
    const o = mk(SANDBOX); o.g.addPart('resistor', 0, 5, 2, 0); tick(o.g);
    expect(recorderOf(o.canvas).texts.some(x => x.includes('locked'))).toBe(false);
  });

  it('marks fixed parts with a pin', () => {
    const r = mk(L2); const c = recorderOf(r.canvas).calls; tick(r.g);
    expect(recorderOf(r.canvas).calls).toBeGreaterThan(c);
  });

  it('constructor sizes the canvas for the device pixel ratio', () => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true });
    const r = mk(SANDBOX);
    expect([r.canvas.width, r.canvas.height]).toEqual([COLS * CELL * 2, ROWS * CELL * 2]);
    Object.defineProperty(window, 'devicePixelRatio', { value: 0, configurable: true });
    const q = mk(SANDBOX); expect(q.canvas.width).toBe(COLS * CELL);
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
  });

  it('is a Game', () => { expect(mk().g).toBeInstanceOf(Game); expect(pe).toBeTypeOf('function'); });

  it('dispose() stops the loop and detaches the window keyboard listener', () => {
    const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener');
    const r = mk();
    const added = add.mock.calls.find(c => c[0] === 'keydown')![1];
    r.g.start(); r.g.dispose();
    expect(r.g.active).toBe(false);
    expect(remove.mock.calls.some(c => c[0] === 'keydown' && c[1] === added)).toBe(true);
  });
});

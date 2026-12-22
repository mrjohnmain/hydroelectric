// The interactive board: drag & drop, pipe laying, live simulation and tests.
import { diagnose, Diagnosis } from './diagnose';
import { Board, PartInst, WireInst, Pt, cleanParts, cleanWires, normPath, PARTS, CELL, COLS, ROWS, termWorld, rotPt, partFits, partBounds, fmtSI } from './parts';
import { Circuit, TestRun } from './circuit';
import { Level, SANDBOX, EDITOR } from './levels';
import { View, newView, drawBackground, drawWire, drawPart, drawTerminals, wireDistance, wireSegmentAt, effectiveFlip, routeOf, pill, NAVY } from './render';
import { drawSchematic } from './schematic';
import { store } from './store';
import { MARKS, marksOf } from './custom';

export interface TestResult { pass: boolean; results: { text: string; ok: boolean }[]; blown: string[]; stars: number }
export type Selection = { kind: 'part' | 'wire'; id: string } | null;
interface TermHit { part: string; term: number }

export class Game {
  level: Level = SANDBOX;
  board: Board = { parts: [], wires: [] };
  view: View = newView();
  circuit: Circuit;
  speed = 1;
  selection: Selection = null;
  test: TestRun | null = null;
  result: TestResult | null = null;
  failedRuns = 0;
  diag: Diagnosis | null = null;
  active = false;
  onChange: () => void = () => {};
  onTestDone: (r: TestResult) => void = () => {};

  private ctx: CanvasRenderingContext2D;
  private uid = 1;
  private hover: { kind: 'part' | 'wire' | 'term'; id: string; term?: number } | null = null;
  private pointer = { x: -1, y: -1, inside: false };
  private wiring: { from: TermHit; x: number; y: number } | null = null;
  private drag: { id: string; offX: number; offY: number; x0: number; y0: number; sx: number; sy: number; moved: boolean } | null = null;
  private holding: string | null = null;
  private segDrag: { id: string; route: Pt[]; k: number; horiz: boolean; sx: number; sy: number; moved: boolean } | null = null;
  private diagram: HTMLCanvasElement | null = null;
  private ghost: { type: string; variant: number; rot: number; x: number; y: number; ok: boolean } | null = null;
  private wrap: HTMLElement;
  private ov: HTMLElement;
  private ovTarget: Selection = null;
  private overBtns = false;
  private pivot: { id: string; cx: number; cy: number; ox: number; oy: number; rot: number } | null = null;
  private onKey = (e: KeyboardEvent) => this.key(e);
  private hoverUntil = 0;
  private stickyId: string | null = null;
  private lastClient = { x: 0, y: 0 };
  private pan: { sx: number; sy: number; l: number; t: number } | null = null;
  zoomed = false;
  private last = 0;
  private raf = 0;

  constructor(private canvas: HTMLCanvasElement, private tip: HTMLElement) {
    this.wrap = canvas.parentElement!;
    this.circuit = new Circuit(this.board);   // so pointer events before the first level is loaded have something to read
    this.ov = document.createElement('div');
    this.ov.className = 'pbtns';
    this.ov.innerHTML = '<button data-a="rot" title="Rotate (R)" aria-label="Rotate"><svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg></button><button data-a="flip" title="Change the bend" aria-label="Change bend"><svg viewBox="0 0 24 24" class="stroke"><path d="M4 18h7V6h9"/><path d="M16 2.5 20 6l-4 3.5"/></svg></button><button data-a="del" title="Remove (Delete)" aria-label="Remove"><svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>';
    this.wrap.appendChild(this.ov);
    this.ov.addEventListener('pointerdown', e => e.stopPropagation());
    this.ov.addEventListener('pointerenter', () => { this.overBtns = true; });
    this.ov.addEventListener('pointerleave', () => { this.overBtns = false; this.hoverUntil = performance.now() + 300; });
    this.ov.addEventListener('click', e => {
      const a = (e.target as HTMLElement).closest('button')?.dataset.a; if (!a || !this.ovTarget) return;
      this.selection = this.ovTarget;
      if (a === 'rot') this.rotateSelection(); else if (a === 'del') this.deleteSelection(); else this.flipSelectedPipe();
      this.onChange();
    });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = COLS * CELL * dpr; canvas.height = ROWS * CELL * dpr;
    this.ctx = canvas.getContext('2d')!;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('pointercancel', e => this.up(e));
    canvas.addEventListener('pointerleave', () => { this.pointer.inside = false; this.tip.style.display = 'none'; this.hoverUntil = performance.now() + 500; });
    canvas.addEventListener('dblclick', e => this.dbl(e));
    canvas.addEventListener('wheel', e => this.wheel(e), { passive: false });
    canvas.addEventListener('contextmenu', e => { e.preventDefault(); const p = this.pos(e); this.pick(p.x, p.y); this.deleteSelection(); });
    window.addEventListener('keydown', this.onKey);
  }

  /** Forget any half-finished mouse gesture and hover state (when a level is loaded or the board is hidden). */
  private resetInteraction() {
    this.wiring = null; this.drag = null; this.segDrag = null; this.pan = null; this.ghost = null; this.pivot = null;
    this.hover = null; this.stickyId = null; this.hoverUntil = 0; this.overBtns = false; this.ovTarget = null;
    if (this.holding) { const p = this.board.parts.find(q => q.id === this.holding); if (p) p.on = false; }
    this.holding = null;
    this.tip.style.display = 'none';
  }

  // ------------------------------------------------------------ level / inventory
  loadLevel(level: Level) {
    this.level = level;
    this.board = { parts: level.fixed.map(p => ({ ...p })), wires: [] };
    this.uid = 1; this.selection = null; this.test = null; this.result = null; this.failedRuns = 0;
    this.resetInteraction();
    try {
      const saved = JSON.parse(store.get('hydro.board.' + level.id) ?? 'null');
      if (saved && typeof saved === 'object') {
        // a save is untrusted (it can be edited, damaged, or arrive from another device): keep only what is well-formed
        const mine = cleanParts(saved.parts, this.board.parts.map(p => p.id)).map(({ fixed, ...p }) => (void fixed, p));   // a saved part is never a locked one
        const room = level.sandbox ? Infinity : 0;
        const left = new Map<string, number>();
        for (const i of level.inventory) left.set(i.type + ':' + i.variant, i.n);
        for (const p of mine) {
          const k = p.type + ':' + p.variant, n = left.get(k) ?? room;
          if (n > 0) { left.set(k, n - 1); this.board.parts.push(p); }   // never more than the level hands out
        }
        this.board.wires.push(...cleanWires(saved.wires, this.board.parts).filter(w => !w.fixed));
        // new ids must never repeat one already on the board, whatever the save claims
        const used = [...this.board.parts.map(p => p.id), ...this.board.wires.map(w => w.id)].map(id => +id.slice(1)).filter(Number.isInteger);
        this.uid = Math.max(Number.isInteger(saved.uid) ? saved.uid : 100, ...used.map(n => n + 1));
        this.failedRuns = Number.isInteger(saved.failedRuns) && saved.failedRuns > 0 ? saved.failedRuns : 0;
        const fp = saved.fixedPos;
        if (fp && typeof fp === 'object') for (const p of this.board.parts) {
          const m = p.fixed ? fp[p.id] : undefined;
          if (m && Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isInteger(m.rot) && m.rot >= 0 && m.rot <= 3) {
            const moved = { ...p, x: m.x, y: m.y, rot: m.rot };
            if (partFits(moved)) { p.x = m.x; p.y = m.y; p.rot = m.rot; }
          }
        }
      }
    } catch { /* ignore broken saves */ }
    this.rebuild();
  }

  /** Level editor: load a saved spec's board into the editor. */
  /** Zoom in on what has been built (so it is as large as fits), or show the whole board. */
  setZoom(on: boolean) {
    this.zoomed = on;
    this.wrap.classList.toggle('zoomed', on);
    if (!on) { this.canvas.style.width = '100%'; this.wrap.style.height = ''; return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const p of this.board.parts) { const b = partBounds(p); grow(b.x0, b.y0); grow(b.x1, b.y1); }
    for (const w of this.board.wires) for (const q of routeOf(this.board, w)) grow(q.x, q.y);
    if (!Number.isFinite(x0)) { x0 = 0; y0 = 0; x1 = COLS; y1 = ROWS; }
    x0 = Math.max(0, x0 - 0.7); x1 = Math.min(COLS, x1 + 0.7);
    const avail = this.wrap.clientWidth || window.innerWidth - 28;
    const s = Math.max(12, Math.min(40, avail / (x1 - x0)));
    let hc = Math.max(y1 - y0 + 1.4, 240 / s); hc = Math.min(hc, ROWS);
    y0 = Math.max(0, Math.min(ROWS - hc, (y0 + y1) / 2 - hc / 2));
    this.canvas.style.width = COLS * s + 'px';
    this.wrap.style.height = hc * s + 'px';
    this.wrap.scrollLeft = x0 * s; this.wrap.scrollTop = y0 * s;
  }

  /** "Place a component for me": put the next part the reference circuit needs on the board. */
  placeNext(): string {
    const sol = this.level.solution.parts;
    if (this.test) return 'Wait for the test to finish.';
    if (!sol.length) return 'This one needs no extra parts, just pipes between the connectors!';
    const have = this.userParts().map(p => p.type + ':' + p.variant);
    let need: PartInst | null = null;
    for (const sp of sol) {
      const k = sp.type + ':' + sp.variant, i = have.indexOf(k);
      if (i >= 0) have.splice(i, 1); else { need = sp; break; }
    }
    if (!need) return 'You already have every part this circuit needs. Now connect them with pipes!';
    if (this.remaining(need.type, need.variant) <= 0) return 'The part I wanted to place is already used up. Try removing one you placed.';
    const cand: PartInst = { ...need, id: 'g', fixed: undefined };
    const cb = partBounds(cand);
    const clash = this.board.parts.some(p => { const b = partBounds(p); return cb.x1 > b.x0 - 0.1 && cb.x0 < b.x1 + 0.1 && cb.y1 > b.y0 - 0.1 && cb.y0 < b.y1 + 0.1; });
    const def = PARTS[need.type], label = def.variants[need.variant].label;
    const ok = !clash && partFits(cand) ? !!this.addPart(need.type, need.variant, need.x, need.y, need.rot) : this.autoPlace(need.type, need.variant, need.rot);
    return ok ? `Placed a ${def.name} (${label}). Now connect it with pipes!` : 'The board is too crowded. Move something and try again.';
  }

  userParts() { return this.board.parts.filter(p => !p.fixed); }
  remaining(type: string, variant: number): number {
    if (this.level.sandbox) return Infinity;
    const item = this.level.inventory.find(i => i.type === type && i.variant === variant);
    if (!item) return 0;
    return item.n - this.userParts().filter(p => p.type === type && p.variant === variant).length;
  }

  private save() {
    const fixedPos: Record<string, { x: number; y: number; rot: number }> = {};
    for (const p of this.board.parts) if (p.fixed) fixedPos[p.id] = { x: p.x, y: p.y, rot: p.rot };
    const u = { parts: this.userParts(), wires: this.board.wires.filter(w => !w.fixed), uid: this.uid, fixedPos, failedRuns: this.failedRuns };
    try { store.set('hydro.board.' + this.level.id, JSON.stringify(u)); } catch { /* storage full */ }
  }

  /** Called after any edit: rebuild the physics from the board and start from rest. */
  rebuild() {
    this.circuit = new Circuit(this.board);
    this.view.circuit = this.circuit;
    this.view.phase.clear();
    this.test = null;
    this.diag = this.failedRuns > 0 ? diagnose(this.board) : null;
    this.save();
    this.onChange();
  }

  clearBoard() {
    this.board = { parts: this.level.fixed.map(p => ({ ...p })), wires: [] };
    this.selection = null; this.result = null;
    this.rebuild();
  }

  // ------------------------------------------------------------ editing
  addPart(type: string, variant: number, x: number, y: number, rot: number): PartInst | null {
    if (this.test || this.remaining(type, variant) <= 0) return null;
    const p: PartInst = { id: 'u' + this.uid++, type, variant, x, y, rot };
    if (type === 'switch' || type === 'button') p.on = false;
    if (type === 'rheostat') p.dial = 0.5;
    if (!partFits(p)) return null;
    this.board.parts.push(p);
    this.selection = { kind: 'part', id: p.id }; this.result = null;
    this.rebuild();
    return p;
  }
  deleteSelection() {
    if (!this.selection || this.test) return;
    if (this.selection.kind === 'part') {
      const p = this.board.parts.find(q => q.id === this.selection!.id);
      if (!p || p.fixed) return;
      this.board.parts = this.board.parts.filter(q => q !== p);
      this.board.wires = this.board.wires.filter(w => w.a.part !== p.id && w.b.part !== p.id);
    } else {
      const w = this.board.wires.find(q => q.id === this.selection!.id);
      if (!w || w.fixed) return;
      this.board.wires = this.board.wires.filter(q => q !== w);
    }
    this.selection = null; this.result = null; this.rebuild();
  }
  rotateSelection() {
    if (this.ghost) { this.ghost.rot = (this.ghost.rot + 1) % 4; return; }
    if (this.test || this.selection?.kind !== 'part') return;
    const p = this.board.parts.find(q => q.id === this.selection!.id);
    if (!p) return;
    // Spin about the middle of the part's connectors. The exact centre is remembered between
    // presses so four turns bring it back to where it started (the origin snaps to the grid).
    const T = PARTS[p.type].terms;
    const lc = { x: (Math.min(...T.map(t => t.x)) + Math.max(...T.map(t => t.x))) / 2, y: (Math.min(...T.map(t => t.y)) + Math.max(...T.map(t => t.y))) / 2 };
    const m = this.pivot;
    let C: { x: number; y: number };
    if (m && m.id === p.id && m.ox === p.x && m.oy === p.y && m.rot === p.rot) C = { x: m.cx, y: m.cy };
    else { const [rx, ry] = rotPt(lc.x, lc.y, p.rot); C = { x: p.x + rx, y: p.y + ry }; }
    p.rot = (p.rot + 1) % 4;
    const [nx, ny] = rotPt(lc.x, lc.y, p.rot);
    p.x = Math.round(C.x - nx); p.y = Math.round(C.y - ny);
    // keep every connector on the board
    for (let i = 0; i < T.length; i++) {
      const t = termWorld(p, i);
      if (t.x < 0.5) p.x += Math.ceil(0.5 - t.x); else if (t.x > COLS - 0.5) p.x -= Math.ceil(t.x - (COLS - 0.5));
      if (t.y < 0.5) p.y += Math.ceil(0.5 - t.y); else if (t.y > ROWS - 0.5) p.y -= Math.ceil(t.y - (ROWS - 0.5));
    }
    this.pivot = { id: p.id, cx: C.x, cy: C.y, ox: p.x, oy: p.y, rot: p.rot };
    this.result = null; this.rebuild();
  }
  flipSelectedPipe() {
    if (this.selection?.kind !== 'wire') return;
    const w = this.board.wires.find(q => q.id === this.selection!.id);
    if (!w) return;
    if (w.pts !== undefined) w.pts = undefined; // back to the automatic route
    else w.flip = !effectiveFlip(this.board, w);
    this.save(); this.onChange();
  }
  /** Joins two connectors with a pipe (used by dragging and by the keyboard panel). Returns the pipe or null. */
  connect(f: TermHit, t: TermHit): WireInst | null {
    if (this.test || (f.part === t.part && f.term === t.term)) return null;
    const has = (id: string, n: number) => { const p = this.board.parts.find(q => q.id === id); return !!p && n >= 0 && n < PARTS[p.type].terms.length; };
    if (!has(f.part, f.term) || !has(t.part, t.term)) return null;
    const same = (w: WireInst, a: TermHit, b: TermHit) => w.a.part === a.part && w.a.term === a.term && w.b.part === b.part && w.b.term === b.term;
    if (this.board.wires.some(w => same(w, f, t) || same(w, t, f))) return null;
    const w: WireInst = { id: 'w' + this.uid++, a: { part: f.part, term: f.term }, b: { part: t.part, term: t.term } };
    this.board.wires.push(w);
    this.selection = { kind: 'wire', id: w.id }; this.result = null;
    this.rebuild();
    return w;
  }
  /** Moves a part by whole grid cells if it still fits on the board. */
  movePart(id: string, dx: number, dy: number): boolean {
    const p = this.board.parts.find(q => q.id === id);
    if (!p || this.test) return false;
    const moved: PartInst = { ...p, x: p.x + dx, y: p.y + dy };
    if (!partFits(moved)) return false;
    p.x = moved.x; p.y = moved.y; this.result = null; this.rebuild();
    return true;
  }
  removeWire(id: string) { this.selection = { kind: 'wire', id }; this.deleteSelection(); }
  select(sel: Selection) { this.selection = sel; this.onChange(); }
  /** Selects the next (or previous) part, then pipe — for keyboard users. Returns what was selected. */
  cycleSelection(dir: 1 | -1): Selection {
    const all: NonNullable<Selection>[] = [...this.board.parts.map(p => ({ kind: 'part' as const, id: p.id })), ...this.board.wires.map(w => ({ kind: 'wire' as const, id: w.id }))];
    if (!all.length) { this.select(null); return null; }
    const cur = all.findIndex(a => a.kind === this.selection?.kind && a.id === this.selection?.id);
    const next = all[(cur + dir + all.length) % all.length];
    this.select(next);
    return next;
  }
  setDiagram(c: HTMLCanvasElement | null) { this.diagram = c; }
  setDial(id: string, v: number) {
    const p = this.board.parts.find(q => q.id === id);
    if (p) p.dial = Math.max(0, Math.min(1, v));
  }
  toggle(p: PartInst) { if (!this.test) { p.on = !p.on; this.onChange(); } }
  selectedPart(): PartInst | null {
    return this.selection?.kind === 'part' ? this.board.parts.find(p => p.id === this.selection!.id) ?? null : null;
  }

  // ------------------------------------------------------------ tray drag support
  /** Shows a ghost of a tray item under the pointer; returns true if over the board. */
  trayDrag(type: string, variant: number, cx: number, cy: number): boolean {
    const r = this.canvas.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) { this.ghost = null; return false; }
    if (!(r.width > 0) || !(r.height > 0)) { this.ghost = null; return false; }
    const x = (cx - r.left) * (COLS * CELL / r.width), y = (cy - r.top) * (ROWS * CELL / r.height);
    const rot = this.ghost?.type === type ? this.ghost.rot : 0;
    const o = this.snapOrigin(type, rot, x, y);
    const inst: PartInst = { id: 'g', type, variant, x: o.x, y: o.y, rot };
    this.ghost = { type, variant, rot, x: o.x, y: o.y, ok: partFits(inst) };
    return true;
  }
  trayDrop(type: string, variant: number): boolean {
    const g = this.ghost; this.ghost = null;
    if (!g || !g.ok) return false;
    return !!this.addPart(type, variant, g.x, g.y, g.rot);
  }
  cancelGhost() { this.ghost = null; }
  /** Click-to-add: drop a part on the first free spot of the board. */
  autoPlace(type: string, variant: number, rot = 0): boolean {
    for (let y = 2; y <= 12; y += 3) for (let x = 7; x <= 20; x += 3) {
      const cand: PartInst = { id: 'g', type, variant, x, y, rot };
      const cb = partBounds(cand);
      const clash = this.board.parts.some(p => { const b = partBounds(p); return cb.x1 > b.x0 - 0.2 && cb.x0 < b.x1 + 0.2 && cb.y1 > b.y0 - 0.2 && cb.y0 < b.y1 + 0.2; });
      if (!clash && partFits(cand)) return !!this.addPart(type, variant, x, y, rot);
    }
    return false;
  }
  private snapOrigin(type: string, rot: number, px: number, py: number) {
    const def = PARTS[type];
    const cx = def.terms.reduce((s, t) => s + t.x, 0) / def.terms.length, cy = def.terms.reduce((s, t) => s + t.y, 0) / def.terms.length;
    const [rx, ry] = rotPt(cx, cy, rot);
    return { x: Math.round(px / CELL - rx), y: Math.round(py / CELL - ry) };
  }

  // ------------------------------------------------------------ hit testing
  private pos(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return { x: -1, y: -1 };   // the board is hidden or has no size: nothing can be under the pointer
    return { x: (e.clientX - r.left) * (COLS * CELL / r.width), y: (e.clientY - r.top) * (ROWS * CELL / r.height) };
  }
  private hitR = 14;
  private termAt(x: number, y: number, r = this.hitR): TermHit | null {
    let best: TermHit | null = null, bd = r;
    for (const p of this.board.parts) PARTS[p.type].terms.forEach((_, ti) => {
      const t = termWorld(p, ti), d = Math.hypot(t.x * CELL - x, t.y * CELL - y);
      if (d < bd) { bd = d; best = { part: p.id, term: ti }; }
    });
    return best;
  }
  private partAt(x: number, y: number): PartInst | null {
    for (let k = this.board.parts.length - 1; k >= 0; k--) {
      const p = this.board.parts[k], b = PARTS[p.type].bounds;
      const [lx, ly] = rotPt(x / CELL - p.x, y / CELL - p.y, 4 - p.rot);
      if (lx >= b.x0 && lx <= b.x1 && ly >= b.y0 && ly <= b.y1) return p;
    }
    return null;
  }
  private wireAt(x: number, y: number): WireInst | null {
    let best: WireInst | null = null, bd = 9;
    for (const w of this.board.wires) { const d = wireDistance(this.board, w, x, y); if (d < bd) { bd = d; best = w; } }
    return best;
  }
  private pick(x: number, y: number) {
    const t = this.termAt(x, y); if (t) { this.selection = null; return; }
    const p = this.partAt(x, y);
    if (p) { this.selection = { kind: 'part', id: p.id }; return; }
    const w = this.wireAt(x, y);
    this.selection = w ? { kind: 'wire', id: w.id } : null;
  }

  // ------------------------------------------------------------ pointer events
  private down(e: PointerEvent) {
    if (e.button === 2) return;
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone (synthetic or cancelled event) */ }
    const { x, y } = this.pos(e);
    const sc = this.canvas.getBoundingClientRect().width / (COLS * CELL);
    this.hitR = Math.max(13, (e.pointerType === 'touch' ? 24 : 13) / sc);
    const t = this.termAt(x, y);
    if (t && !this.test) { this.wiring = { from: t, x, y }; this.selection = null; this.onChange(); return; }
    const p = this.partAt(x, y);
    if (p) {
      this.selection = { kind: 'part', id: p.id };
      if (p.type === 'button' && !this.test) { p.on = true; this.holding = p.id; }
      this.drag = { id: p.id, offX: x / CELL - p.x, offY: y / CELL - p.y, x0: p.x, y0: p.y, sx: x, sy: y, moved: false };
      this.onChange(); return;
    }
    const w = this.wireAt(x, y);
    this.selection = w ? { kind: 'wire', id: w.id } : null;
    if (w && !this.test && !w.fixed) {
      const sg = wireSegmentAt(this.board, w, x, y);
      this.segDrag = { id: w.id, route: routeOf(this.board, w), k: sg.k, horiz: sg.horiz, sx: x, sy: y, moved: false };
    }
    if (!w && this.zoomed) this.pan = { sx: e.clientX, sy: e.clientY, l: this.wrap.scrollLeft, t: this.wrap.scrollTop };
    this.onChange();
  }

  private move(e: PointerEvent) {
    const { x, y } = this.pos(e);
    this.lastClient = { x: e.clientX, y: e.clientY };
    if (this.pan) { this.wrap.scrollLeft = this.pan.l - (e.clientX - this.pan.sx); this.wrap.scrollTop = this.pan.t - (e.clientY - this.pan.sy); return; }
    this.pointer = { x, y, inside: true };
    if (this.wiring) { this.wiring.x = x; this.wiring.y = y; }
    if (this.segDrag) { this.dragSegment(x, y); return; }
    if (this.drag) {
      const d = this.drag, p = this.board.parts.find(q => q.id === d.id);
      if (!p) { this.drag = null; return; }   // the part was removed mid-drag (Delete key, Clear)
      if (!d.moved && Math.hypot(x - d.sx, y - d.sy) > 5) d.moved = true;
      if (d.moved && !this.test) {
        const nx = Math.round(x / CELL - d.offX), ny = Math.round(y / CELL - d.offY);
        const old = { x: p.x, y: p.y };
        p.x = nx; p.y = ny;
        if (!partFits(p)) { p.x = old.x; p.y = old.y; }
      }
    }
    this.updateHover(e, x, y);
  }

  private up(e: PointerEvent) {
    const { x, y } = this.pos(e);
    this.pan = null;
    if (this.wiring) {
      const t = this.termAt(x, y), f = this.wiring.from;
      this.wiring = null;
      if (t && !(t.part === f.part && t.term === f.term)) {
        this.connect(f, t);
      }
      return;
    }
    if (this.segDrag) { const s = this.segDrag; this.segDrag = null; if (s.moved) { this.result = null; this.save(); this.onChange(); } return; }
    if (this.holding) { const p = this.board.parts.find(q => q.id === this.holding); if (p) p.on = false; this.holding = null; }
    if (this.drag) {
      const d = this.drag, p = this.board.parts.find(q => q.id === d.id);
      this.drag = null;
      if (!p) { /* removed mid-drag */ }
      else if (d.moved && (p.x !== d.x0 || p.y !== d.y0)) { this.result = null; this.rebuild(); }
      else if (!d.moved && p.type === 'switch') this.toggle(p);
    }
    this.onChange();
  }

  /** Drag one straight stretch of pipe sideways (it stays horizontal/vertical and snaps to the grid). */
  private dragSegment(x: number, y: number) {
    const s = this.segDrag!, w = this.board.wires.find(q => q.id === s.id);
    if (!w) return;
    if (!s.moved && Math.hypot(x - s.sx, y - s.sy) > 6) s.moved = true;
    if (!s.moved) return;
    const R = s.route, k = s.k, n = R.length;
    const lim = (v: number, max: number) => Math.max(0, Math.min(max, v));
    const target = s.horiz ? lim(Math.round(y / CELL), ROWS) : lim(Math.round(x / CELL), COLS);
    const d = target - (s.horiz ? R[k].y : R[k].x);
    const sh = (p: Pt): Pt => (s.horiz ? { x: p.x, y: p.y + d } : { x: p.x + d, y: p.y });
    const A = R[k], B = R[k + 1];
    const out: Pt[] = k === 0 ? [A, sh(A), sh(B)] : [...R.slice(0, k), sh(A), sh(B)];
    if (k + 1 === n - 1) out.push(B); else out.push(...R.slice(k + 2));
    w.pts = normPath(out).slice(1, -1);
  }

  private dbl(e: MouseEvent) {
    const { x, y } = this.pos(e);
    if (this.partAt(x, y)) return;
    const w = this.wireAt(x, y);
    if (w) { this.selection = { kind: 'wire', id: w.id }; this.flipSelectedPipe(); }
  }

  private wheel(e: WheelEvent) {
    const { x, y } = this.pos(e);
    const p = this.partAt(x, y);
    if (p?.type === 'rheostat') { e.preventDefault(); this.setDial(p.id, (p.dial ?? 0.5) - Math.sign(e.deltaY) * 0.05); }
  }

  private key(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement)?.tagName;
    if (!this.active || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('[aria-modal="true"]')) return;   // a dialog is open: its keys are not the board's
    const onBoard = e.target === this.canvas;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (e.key === '[' || e.key === ']') { e.preventDefault(); this.cycleSelection(e.key === ']' ? 1 : -1); }
    else if (onBoard && arrows[e.key] && this.selection?.kind === 'part') { e.preventDefault(); this.movePart(this.selection.id, ...arrows[e.key]); }
    else if (onBoard && (e.key === ' ' || e.key === 'Enter') && this.selection?.kind === 'part') {
      const p = this.selectedPart();
      if (p?.type === 'switch') { e.preventDefault(); this.toggle(p); }
    }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelection(); }
    else if (e.key === 'r' || e.key === 'R') this.rotateSelection();
    else if (e.key === 'Escape') { this.selection = null; this.wiring = null; this.onChange(); }
  }

  // ------------------------------------------------------------ hover tooltip
  private updateHover(e: PointerEvent, x: number, y: number) {
    const t = this.termAt(x, y);
    const p = t ? null : this.partAt(x, y);
    const w = t || p ? null : this.wireAt(x, y);
    this.lastClient = { x: e.clientX, y: e.clientY };
    if (e.pointerType !== 'touch') {
      if (p) { this.stickyId = p.id; this.hoverUntil = performance.now() + 700; }
      else if (this.stickyId) {
        // the zone around the part and its little button strip counts as "still hovering"
        const sp = this.board.parts.find(q => q.id === this.stickyId);
        if (sp) {
          const bb = partBounds(sp), gx = x / CELL, gy = y / CELL;
          if (gx > bb.x0 - 0.4 && gx < bb.x1 + 0.4 && gy > bb.y0 - 1.3 && gy < bb.y1 + 0.4) this.hoverUntil = performance.now() + 700;
        }
      }
    }
    this.hover = t ? { kind: 'term', id: t.part, term: t.term } : p ? { kind: 'part', id: p.id } : w ? { kind: 'wire', id: w.id } : null;
    const seg = w ? wireSegmentAt(this.board, w, x, y) : null;
    this.canvas.style.cursor = t ? 'crosshair' : p ? (p.type === 'switch' || p.type === 'button' ? 'pointer' : 'grab') : seg ? (seg.horiz ? 'ns-resize' : 'ew-resize') : 'default';
    const c = this.circuit;
    let html = '';
    if (t) html = `<b>Connector</b><br>Pressure here: <b>${c.termV(t.part, t.term).toFixed(2)} V</b>`;
    else if (p) {
      const def = PARTS[p.type], rt = c.rt.get(p.id)!;
      html = `<b>${def.name}</b> <small>(${def.elec})</small><br>`;
      if (p.type === 'nmos') html += `Gate pressure: <b>${rt.vg.toFixed(2)} V</b><br>Flow: <b>${fmtSI(rt.i, 'A')}</b>`;
      else if (p.type === 'bjt') html += `Base pressure: <b>${rt.vg.toFixed(2)} V</b><br>Base trickle: <b>${fmtSI(rt.i2, 'A')}</b><br>Main flow: <b>${fmtSI(rt.i, 'A')}</b>`;
      else if (p.type === 'transformer') html += `Primary: <b>${fmtSI(rt.v, 'V')}</b>, <b>${fmtSI(rt.i, 'A')}</b><br>Secondary: <b>${fmtSI(rt.v2, 'V')}</b>, <b>${fmtSI(rt.i2, 'A')}</b>`;
      else html += `Pressure across: <b>${fmtSI(rt.v, 'V')}</b><br>Flow: <b>${fmtSI(rt.i, 'A')}</b>`;
      if (p.type === 'lamp' || p.type === 'led') html += `<br>Brightness: <b>${Math.round(rt.b * 100)}%</b>`;
      if (this.level === EDITOR) html += '<hr>' + marksOf(p).map(k => `${MARKS[k].icon} <b>${MARKS[k].label}</b>: ${MARKS[k].text}`).join('<br>');
    } else if (w) {
      const I = c.wireI.get(w.id) ?? 0;
      html = `<b>Pipe</b><br>Pressure: <b>${c.termV(w.a.part, w.a.term).toFixed(2)} V</b><br>Flow: <b>${fmtSI(I, 'A')}</b>`;
    }
    if (html) {
      this.tip.innerHTML = html; this.tip.style.display = 'block';
      const r = this.canvas.getBoundingClientRect();
      const tw = this.tip.offsetWidth, flipL = e.clientX - r.left + 16 + tw > r.width;
      this.tip.style.left = (flipL ? e.clientX - r.left - 16 - tw : e.clientX - r.left + 16) + 'px'; this.tip.style.top = (e.clientY - r.top + 12) + 'px';
    } else this.tip.style.display = 'none';
  }

  // ------------------------------------------------------------ tests
  runTest() {
    const sc = this.level.scenario;
    if (this.test || sc.duration <= 0) return;
    this.selection = null;
    this.rebuild();
    this.test = new TestRun(this.circuit, sc);
    this.result = null;
    this.speed = sc.duration > 14 ? 4 : sc.duration > 7 ? 2 : Math.max(this.speed, 1);
    this.onChange();
  }
  cancelTest() { if (this.test) { this.test.restore(); this.test = null; this.onChange(); } }

  private finishTest() {
    const run = this.test!;
    this.test = null;
    const results = this.level.objectives.map(o => ({ text: o.text, ok: o.test(run.trace) }));
    const blown = run.trace.anyBlown().map(id => PARTS[this.board.parts.find(p => p.id === id)!.type].name);
    const pass = results.every(r => r.ok) && blown.length === 0;
    let stars = 0;
    if (pass) stars = 1 + (this.userParts().length <= this.level.solution.parts.length ? 1 : 0) + (this.failedRuns === 0 ? 1 : 0);
    else this.failedRuns++;
    this.result = { pass, results, blown, stars };
    this.diag = pass ? null : diagnose(this.board);
    this.save();   // failed attempts count towards the stars, so keep them
    this.onChange();
    this.onTestDone(this.result);
  }

  // ------------------------------------------------------------ main loop
  start() { this.active = true; this.last = performance.now(); cancelAnimationFrame(this.raf); const f = (t: number) => { this.frame(t); this.raf = requestAnimationFrame(f); }; this.raf = requestAnimationFrame(f); }
  stop() { this.active = false; cancelAnimationFrame(this.raf); this.resetInteraction(); }
  /** Stop the loop and detach the window-level keyboard listener (the canvas listeners go with the canvas). */
  dispose() { this.stop(); window.removeEventListener('keydown', this.onKey); }

  private frame(now: number) {
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    this.view.time += dt;
    if (this.test) {
      this.test.advance(dt * this.speed);
      if (this.test.done) this.finishTest();
    } else this.circuit.advance(dt * this.speed);
    this.edgeScroll();
    this.draw(dt);
    this.placeOverlay();
    if (this.diagram && this.diagram.offsetParent) drawSchematic(this.diagram, this.board, this.circuit);
    if (this.test) this.onProgress(this.test.t / this.test.scenario.duration);
  }
  onProgress: (f: number) => void = () => {};

  /** While dragging a pipe or part on a zoomed board, scroll when the pointer nears the edge. */
  private edgeScroll() {
    if (!this.zoomed || !(this.wiring || this.drag?.moved || this.segDrag?.moved)) return;
    const r = this.wrap.getBoundingClientRect(), m = 36, v = 9, { x, y } = this.lastClient;
    if (x < r.left + m) this.wrap.scrollLeft -= v; else if (x > r.right - m) this.wrap.scrollLeft += v;
    if (y < r.top + m) this.wrap.scrollTop -= v; else if (y > r.bottom - m) this.wrap.scrollTop += v;
    const p = this.pos({ clientX: x, clientY: y });
    if (this.wiring) { this.wiring.x = p.x; this.wiring.y = p.y; }
  }

  private placeOverlay() {
    const ov = this.ov;
    let target: Selection = null;
    if (!this.test && !this.wiring && !(this.drag?.moved)) {
      if (this.selection) target = this.selection;
      else if (this.stickyId && (performance.now() < this.hoverUntil || this.overBtns)) target = { kind: 'part', id: this.stickyId };
    }
    let yb = -1, x = 0, y = 0, rot = false, flip = false, del = true;
    if (target?.kind === 'part') {
      const p = this.board.parts.find(q => q.id === target!.id);
      if (!p) target = null; else { const b = partBounds(p); x = b.x1 * CELL; y = b.y0 * CELL; rot = true; del = !p.fixed; yb = b.y1 * CELL; }
    } else if (target?.kind === 'wire') {
      const w = this.board.wires.find(q => q.id === target!.id);
      if (!w || w.fixed) target = null;
      else {
        const r = routeOf(this.board, w); flip = r.length > 2 || w.pts !== undefined;
        const m = r.length > 2 ? r[1] : { x: (r[0].x + r[1].x) / 2, y: (r[0].y + r[1].y) / 2 };
        x = m.x * CELL + 22; y = m.y * CELL;
        (ov.children[1] as HTMLElement).title = w.pts !== undefined ? 'Back to the automatic route' : 'Change the bend';
      }
    }
    this.ovTarget = target;
    if (!target) { ov.style.display = 'none'; return; }
    const sc = this.canvas.clientWidth / (COLS * CELL);
    ov.style.display = 'flex';
    ov.style.left = x * sc + 'px'; const bh = ov.offsetHeight || 30;
    // 4px above the highlight box, right-aligned; if there is no room above (part near the top edge) go below it instead of covering the connectors
    ov.style.top = (y * sc - bh - 4 < 0 && yb >= 0 ? yb * sc + 4 : Math.max(2, y * sc - bh - 4)) + 'px';
    (ov.children[0] as HTMLElement).style.display = rot ? '' : 'none';
    (ov.children[1] as HTMLElement).style.display = flip ? '' : 'none';
    (ov.children[2] as HTMLElement).style.display = del ? '' : 'none';
  }

  private draw(dt: number) {
    const ctx = this.ctx, b = this.board;
    drawBackground(ctx);
    const selW = this.selection?.kind === 'wire' ? this.selection.id : null;
    for (const w of b.wires) drawWire(ctx, b, w, this.view, w.id === selW ? 'selected' : this.hover?.kind === 'wire' && this.hover.id === w.id ? 'hover' : 'normal', dt);
    const selP = this.selection?.kind === 'part' ? this.selection.id : null;
    for (const p of b.parts) drawPart(ctx, p, this.view, dt, { selected: p.id === selP, hover: this.hover?.kind === 'part' && this.hover.id === p.id });
    for (const p of b.parts) if (p.fixed) {
      const bb = PARTS[p.type].bounds; ctx.save(); ctx.translate(p.x * CELL, p.y * CELL); ctx.rotate(p.rot * Math.PI / 2);
      ctx.beginPath(); ctx.arc((bb.x0 + 0.1) * CELL, (bb.y0 + 0.1) * CELL, 4, 0, 7); ctx.fillStyle = '#b2bec3'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = NAVY; ctx.stroke(); ctx.restore();
    }
    const hot = this.hover?.kind === 'term' ? { part: this.hover.id, term: this.hover.term! } : null;
    drawTerminals(ctx, b, hot, this.diag?.open, performance.now());
    if (this.wiring) {
      const f = this.wiring.from, p = b.parts.find(q => q.id === f.part)!, a = termWorld(p, f.term);
      const tt = this.termAt(this.wiring.x, this.wiring.y);
      const end = tt ? termWorld(b.parts.find(q => q.id === tt.part)!, tt.term) : { x: this.wiring.x / CELL, y: this.wiring.y / CELL };
      ctx.beginPath(); ctx.moveTo(a.x * CELL, a.y * CELL); ctx.lineTo(end.x * CELL, end.y * CELL);
      ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(27,42,78,0.55)'; ctx.setLineDash([12, 9]); ctx.lineCap = 'round'; ctx.stroke(); ctx.setLineDash([]);
    }
    if (this.ghost) {
      const g = this.ghost;
      drawPart(ctx, { id: 'ghost', type: g.type, variant: g.variant, x: g.x, y: g.y, rot: g.rot }, newView(), 0, { alpha: 0.75, ghostOk: g.ok });
    }
    if (this.level === EDITOR) for (const p of b.parts) {
      const bb = partBounds(p);
      pill(ctx, marksOf(p).map(k => MARKS[k].icon).join(' '), (bb.x0 + bb.x1) / 2 * CELL, bb.y0 * CELL - 14, p.give ? '#c8f7dc' : '#e6e9f0', NAVY, 20);
    }
    // test banner
    if (this.test) {
      const ph = this.test.t.toFixed(1);
      pill(ctx, `⏱ Testing… ${ph}s / ${this.test.scenario.duration}s  ·  ×${this.speed}`, COLS * CELL / 2, 18, '#ffd32a');
    }
    // sparks warning
    if (b.parts.some(p => this.circuit.rt.get(p.id)?.arc)) pill(ctx, '⚡ Spark! A coil is fighting the switch – that’s a huge pressure spike', COLS * CELL / 2, 44, '#ff4757', '#fff');
    for (const p of b.parts) if (this.circuit.rt.get(p.id)?.blown) { pill(ctx, `💥 ${PARTS[p.type].name} burnt out! Edit the circuit to restart`, COLS * CELL / 2, ROWS * CELL - 16, '#ff4757', '#fff'); break; }
  }
}

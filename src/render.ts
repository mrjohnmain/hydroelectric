// Cartoon rendering: pipes coloured by pressure, droplets that flow with the
// current, and every part drawn as its water-world cousin.
import { Board, PartInst, WireInst, PARTS, CELL, COLS, ROWS, termWorld, partBounds, sizeFrac, rotPt, wirePath, normPath, fmtSI } from './parts';
import { Circuit, PartRT } from './circuit';

export const NAVY = '#1b2a4e';
const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export interface View {
  circuit: Circuit | null;
  anim: Map<string, number>;      // per-part animation state (lever positions etc.)
  phase: Map<string, number>;     // per-pipe droplet phase (px)
  time: number;                   // real seconds, for wobble
}
export const newView = (): View => ({ circuit: null, anim: new Map(), phase: new Map(), time: 0 });

// ---------- colour helpers ----------
const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const A = hex(a), B = hex(b);
  return `rgb(${A.map((x, i) => Math.round(lerp(x, B[i], t))).join(',')})`;
};
export function pressureColor(v: number, vmax: number): string {
  const t = clamp(v / vmax, -1, 1);
  if (t < 0) return mix('#38bdf8', '#34d399', -t);
  return t < 0.5 ? mix('#38bdf8', '#a78bfa', t * 2) : mix('#a78bfa', '#ff5e7e', (t - 0.5) * 2);
}

// ---------- geometry ----------
function rectHit(a: { x: number; y: number }, b: { x: number; y: number }, r: { x0: number; y0: number; x1: number; y1: number }) {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  return x1 > r.x0 && x0 < r.x1 && y1 > r.y0 && y0 < r.y1;
}
export function routeOf(board: Board, w: WireInst): { x: number; y: number }[] {
  const pa = board.parts.find(p => p.id === w.a.part)!, pb = board.parts.find(p => p.id === w.b.part)!;
  const a = termWorld(pa, w.a.term), b = termWorld(pb, w.b.term);
  if (w.pts !== undefined) return normPath([a, ...w.pts, b]);
  if (w.flip !== undefined) return wirePath(a, b, w.flip);
  const score = (flip: boolean) => {
    const path = wirePath(a, b, flip);
    let n = 0;
    for (let k = 0; k + 1 < path.length; k++)
      for (const p of board.parts) {
        if (p === pa || p === pb) continue;
        const bb = partBounds(p);
        if (rectHit(path[k], path[k + 1], { x0: bb.x0 + 0.1, y0: bb.y0 + 0.1, x1: bb.x1 - 0.1, y1: bb.y1 - 0.1 })) n++;
      }
    return n;
  };
  return wirePath(a, b, score(true) < score(false));
}
export function effectiveFlip(board: Board, w: WireInst): boolean {
  const r = routeOf(board, w);
  if (r.length < 3) return false;
  const a = r[0]; return r[1].x === a.x; // vertical first => flip
}

function pathLen(pts: { x: number; y: number }[]) {
  let L = 0; for (let k = 0; k + 1 < pts.length; k++) L += Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y); return L;
}
function pointAt(pts: { x: number; y: number }[], d: number) {
  for (let k = 0; k + 1 < pts.length; k++) {
    const L = Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y);
    if (d <= L || k === pts.length - 2) { const t = L ? d / L : 0; return { x: lerp(pts[k].x, pts[k + 1].x, t), y: lerp(pts[k].y, pts[k + 1].y, t) }; }
    d -= L;
  }
  return pts[0];
}

/** Droplet speed in px/s for a given current (amps). Sign = direction. */
export const flowSpeed = (i: number) => (Math.abs(i) < 2e-5 ? 0 : Math.sign(i) * clamp(14 + 520 * Math.sqrt(Math.abs(i)), 0, 260));

function drawDroplets(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], phase: number, current: number, spacing = 26) {
  if (Math.abs(current) < 2e-5) return;
  const L = pathLen(pts);
  const n = Math.floor(L / spacing);
  const r = clamp(2.6 + 6 * Math.sqrt(Math.abs(current)), 2.6, 4.6);
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  for (let k = 0; k <= n; k++) {
    let d = (phase + k * spacing) % (n * spacing + spacing);
    if (d < 0) d += n * spacing + spacing;
    if (d > L) continue;
    const p = pointAt(pts, d);
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
  }
}

// ---------- background ----------
export function drawBackground(ctx: CanvasRenderingContext2D) {
  const W = COLS * CELL, H = ROWS * CELL;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#d7f1ff'); g.addColorStop(1, '#fff4d6');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(27,42,78,0.16)';
  for (let x = 1; x < COLS; x++) for (let y = 1; y < ROWS; y++) { ctx.beginPath(); ctx.arc(x * CELL, y * CELL, 1.8, 0, TAU); ctx.fill(); }
}

// ---------- pipes ----------
const PIPE_OUT = 17, PIPE_IN = 11;
export function drawWire(ctx: CanvasRenderingContext2D, board: Board, w: WireInst, view: View, state: 'normal' | 'hover' | 'selected', dt: number) {
  const pts = routeOf(board, w).map(p => ({ x: p.x * CELL, y: p.y * CELL }));
  const c = view.circuit, vmax = c?.vmax ?? 3;
  const va = c ? c.termV(w.a.part, w.a.term) : 0, vb = c ? c.termV(w.b.part, w.b.term) : 0;
  const cur = c?.wireI.get(w.id) ?? 0;
  const path = () => { ctx.beginPath(); pts.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  path(); ctx.strokeStyle = state === 'selected' ? '#fff' : NAVY; ctx.lineWidth = PIPE_OUT + (state === 'normal' ? 0 : 4); ctx.stroke();
  if (state === 'selected') { path(); ctx.strokeStyle = NAVY; ctx.lineWidth = PIPE_OUT; ctx.stroke(); }
  const a = pts[0], b = pts[pts.length - 1];
  const gr = ctx.createLinearGradient(a.x, a.y, b.x === a.x && b.y === a.y ? a.x + 1 : b.x, b.y);
  gr.addColorStop(0, pressureColor(va, vmax)); gr.addColorStop(1, pressureColor(vb, vmax));
  path(); ctx.strokeStyle = gr; ctx.lineWidth = PIPE_IN; ctx.stroke();
  path(); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2.5; ctx.translate(0, -2.5); ctx.stroke(); ctx.translate(0, 2.5);
  const ph = (view.phase.get(w.id) ?? 0) + flowSpeed(cur) * dt;
  view.phase.set(w.id, ph);
  drawDroplets(ctx, pts, ph, cur);
}

/** Which segment of a pipe is under the pointer (px), and how far away it is. */
export function wireSegmentAt(board: Board, w: WireInst, px: number, py: number): { k: number; dist: number; horiz: boolean } {
  const pts = routeOf(board, w);
  let best = { k: 0, dist: Infinity, horiz: true };
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = pts[k].x * CELL, ay = pts[k].y * CELL, bx = pts[k + 1].x * CELL, by = pts[k + 1].y * CELL;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best.dist) best = { k, dist: d, horiz: pts[k].y === pts[k + 1].y };
  }
  return best;
}

/** Distance in px from point to a wire's route (for clicking/hovering). */
export function wireDistance(board: Board, w: WireInst, px: number, py: number): number {
  const pts = routeOf(board, w);
  let best = Infinity;
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = pts[k].x * CELL, ay = pts[k].y * CELL, bx = pts[k + 1].x * CELL, by = pts[k + 1].y * CELL;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

// ---------- parts ----------
function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const OL = 0.075;
function fillOl(ctx: CanvasRenderingContext2D, fill: string | CanvasGradient, w = OL) {
  ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = w; ctx.strokeStyle = NAVY; ctx.lineJoin = 'round'; ctx.stroke();
}
function shiny(ctx: CanvasRenderingContext2D, c1: string, y0: number, y1: number) {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, mix(c1, '#ffffff', 0.45)); g.addColorStop(0.5, c1); g.addColorStop(1, mix(c1, '#000000', 0.18));
  return g;
}
function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); }
function zigzag(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, n: number, amp: number) {
  ctx.beginPath(); ctx.moveTo(x0, y0);
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
  for (let k = 1; k < n * 2; k++) {
    const t = k / (n * 2), s = k % 2 ? 1 : -1;
    ctx.lineTo(x0 + dx * t + nx * amp * s, y0 + dy * t + ny * amp * s);
  }
  ctx.lineTo(x1, y1);
}
function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, a: number) {
  if (a <= 0.02) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color.replace('A', String(Math.min(1, a)))); g.addColorStop(1, color.replace('A', '0'));
  ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
}
function spokes(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, n: number, ang: number, width: number, color: string) {
  ctx.lineCap = 'round';
  for (let k = 0; k < n; k++) {
    const a = ang + (k * TAU) / n;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.lineWidth = width + OL * 2; ctx.strokeStyle = NAVY; ctx.stroke();
    ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke();
  }
}

export interface PartDrawOpts { alpha?: number; ghostOk?: boolean; selected?: boolean; hover?: boolean; hideReadouts?: boolean }

export function drawPart(ctx: CanvasRenderingContext2D, p: PartInst, view: View, dt: number, o: PartDrawOpts = {}) {
  const def = PARTS[p.type];
  const c = view.circuit;
  const rt: PartRT | undefined = c?.rt.get(p.id);
  const vmax = c?.vmax ?? 3;
  const frac = sizeFrac(p);
  const val = def.variants[p.variant] ?? def.variants[0];
  const tv = (i: number) => (c ? c.termV(p.id, i) : 0);
  const i = rt?.i ?? 0, v = rt?.v ?? 0;
  const ai = Math.abs(i);
  const water = pressureColor((tv(0) + tv(1)) / 2, vmax);
  const wA = pressureColor(tv(0), vmax), wB = pressureColor(tv(1), vmax);

  // spin accumulation (once per frame, here for simplicity)
  if (rt) {
    const k = p.type === 'transformer' ? 40 : p.type === 'inductor' ? 90 : p.type === 'motor' ? 140 : p.type === 'lamp' ? 55 : p.type === 'ammeter' ? 60 : 50;
    const sgn = p.type === 'pump' || p.type === 'acpump' ? 1 : Math.sign(i);
    rt.spin += sgn * Math.sqrt(ai) * k * dt * (p.type === 'inductor' ? Math.sqrt(ai) : 1);
  }
  const spin = rt?.spin ?? 0;

  ctx.save();
  ctx.globalAlpha = o.alpha ?? 1;
  ctx.translate(p.x * CELL, p.y * CELL);
  ctx.rotate((p.rot * Math.PI) / 2);
  ctx.scale(CELL, CELL);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // selection / ghost halo
  const bnd = def.bounds;
  if (o.selected || o.hover || o.ghostOk !== undefined) {
    rr(ctx, bnd.x0, bnd.y0, bnd.x1 - bnd.x0, bnd.y1 - bnd.y0, 0.3);
    ctx.fillStyle = o.ghostOk === false ? 'rgba(255,60,60,0.25)' : o.selected ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.35)';
    ctx.fill();
    if (o.selected) { ctx.setLineDash([0.15, 0.12]); ctx.lineWidth = 0.06; ctx.strokeStyle = NAVY; ctx.stroke(); ctx.setLineDash([]); }
  }

  // pipe stubs from the terminals into the body
  const stub = (x0: number, x1: number, y: number, col: string) => {
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y);
    ctx.lineWidth = PIPE_OUT / CELL; ctx.strokeStyle = NAVY; ctx.stroke();
    ctx.lineWidth = PIPE_IN / CELL; ctx.strokeStyle = col; ctx.stroke();
  };
  if (p.type === 'nmos' || p.type === 'bjt') {
    const gc = pressureColor(tv(0), vmax);
    stub(0, 1.0, 1, gc);
    stub(2, 3, 0, pressureColor(tv(1), vmax)); stub(2, 3, 2, pressureColor(tv(2), vmax));
    ctx.beginPath(); ctx.moveTo(2, 0); ctx.lineTo(2, 2); ctx.lineWidth = PIPE_OUT / CELL; ctx.strokeStyle = NAVY; ctx.stroke();
    const gr = ctx.createLinearGradient(0, 0, 0, 2); gr.addColorStop(0, pressureColor(tv(1), vmax)); gr.addColorStop(1, pressureColor(tv(2), vmax));
    ctx.lineWidth = PIPE_IN / CELL; ctx.strokeStyle = gr; ctx.stroke();
  } else if (p.type === 'transformer') {
    stub(0, 0.8, 0, pressureColor(tv(0), vmax)); stub(0, 0.8, 2, pressureColor(tv(1), vmax));
    stub(2.2, 3, 0, pressureColor(tv(2), vmax)); stub(2.2, 3, 2, pressureColor(tv(3), vmax));
  } else {
    stub(0, 1.5, 0, wA); stub(1.5, 3, 0, wB);
  }

  const dropsAlong = (pts: [number, number][]) => {
    const px = pts.map(([x, y]) => ({ x: x * CELL, y: y * CELL }));
    ctx.save(); ctx.scale(1 / CELL, 1 / CELL);
    const key = p.id + ':body';
    const ph = (view.phase.get(key) ?? 0) + flowSpeed(i) * dt;
    view.phase.set(key, ph);
    drawDroplets(ctx, px, ph, i, 22);
    ctx.restore();
  };

  const dropsPath = (key: string, pts: [number, number][], cur: number) => {
    const ph = (view.phase.get(p.id + key) ?? 0) + flowSpeed(cur) * dt; view.phase.set(p.id + key, ph);
    ctx.save(); ctx.scale(1 / CELL, 1 / CELL);
    drawDroplets(ctx, pts.map(([x, y]) => ({ x: x * CELL, y: y * CELL })), ph, cur, 22);
    ctx.restore();
  };

  switch (p.type) {
    case 'pump': case 'acpump': {
      const ac = p.type === 'acpump';
      rr(ctx, 0.45, -0.95, 2.1, 1.9, 0.45); fillOl(ctx, shiny(ctx, ac ? '#ff9f43' : '#ff6b6b', -0.95, 0.95));
      circle(ctx, 1.5, 0, 0.68); fillOl(ctx, '#f4fbff');
      if (!ac) {
        spokes(ctx, 1.5, 0, 0.58, 5, spin, 0.2, '#38bdf8');
        circle(ctx, 1.5, 0, 0.14); fillOl(ctx, '#ffd32a', 0.05);
      } else {
        // piston: position follows the pressure being delivered
        const pos = clamp(v / 7, -1, 1) * 0.35;
        ctx.fillStyle = '#cfeaff'; ctx.fillRect(0.9, -0.38, 1.2, 0.76);
        rr(ctx, 1.4 + pos, -0.5, 0.2, 1.0, 0.06); fillOl(ctx, '#7f8fa6', 0.05);
        ctx.beginPath(); ctx.moveTo(1.5 + pos, 0); ctx.lineTo(2.2, 0); ctx.lineWidth = 0.12; ctx.strokeStyle = NAVY; ctx.stroke();
      }
      break;
    }
    case 'resistor': case 'rheostat': {
      const rh = p.type === 'rheostat';
      const dial = p.dial ?? 0.5;
      const squeeze = rh ? dial : frac;
      rr(ctx, 0.6, -0.62, 1.8, 1.24, 0.3); fillOl(ctx, shiny(ctx, rh ? '#f6a609' : '#feca57', -0.62, 0.62));
      const gap = lerp(0.2, 0.04, squeeze);
      ctx.beginPath(); ctx.moveTo(0.6, -0.2); ctx.quadraticCurveTo(1.15, -0.2, 1.5 - 0.25, -gap); ctx.lineTo(1.75, -gap);
      ctx.quadraticCurveTo(1.85, -0.2, 2.4, -0.2); ctx.lineTo(2.4, 0.2); ctx.quadraticCurveTo(1.85, 0.2, 1.75, gap); ctx.lineTo(1.25, gap);
      ctx.quadraticCurveTo(1.15, 0.2, 0.6, 0.2); ctx.closePath(); fillOl(ctx, water, 0.05);
      // squeezing clamps
      for (const s of [-1, 1]) {
        rr(ctx, 1.25, s < 0 ? -gap - 0.17 : gap, 0.5, 0.17, 0.05);
        fillOl(ctx, '#9aa7b8', 0.04);
      }
      if (rh) {
        circle(ctx, 1.5, -0.95 - 0.05, 0.32); fillOl(ctx, '#fff6dd', 0.05);
        const a = -Math.PI * 0.85 + dial * Math.PI * 1.7 - Math.PI / 2 + Math.PI / 2;
        ctx.beginPath(); ctx.moveTo(1.5, -1.0); ctx.lineTo(1.5 + Math.cos(a) * 0.26, -1.0 + Math.sin(a) * 0.26); ctx.lineWidth = 0.09; ctx.strokeStyle = '#e84118'; ctx.stroke();
      }
      dropsAlong([[0, 0], [3, 0]]);
      break;
    }
    case 'capacitor': {
      const h = 0.75 + 0.4 * frac;
      rr(ctx, 0.5, -h, 2.0, h * 2, 0.35); fillOl(ctx, 'rgba(210,240,255,0.95)');
      const d = clamp(v / vmax, -1, 1) * 0.42; // membrane bulges toward the lower-pressure side
      const mx = 1.5 + d;
      ctx.save(); rr(ctx, 0.5, -h, 2.0, h * 2, 0.35); ctx.clip();
      ctx.beginPath(); ctx.moveTo(0.5, -h); ctx.lineTo(mx - d * 0.6, -h); ctx.quadraticCurveTo(mx + d * 0.9, 0, mx - d * 0.6, h); ctx.lineTo(0.5, h); ctx.closePath();
      ctx.fillStyle = wA; ctx.globalAlpha = 0.8 * (o.alpha ?? 1); ctx.fill();
      ctx.beginPath(); ctx.moveTo(2.5, -h); ctx.lineTo(mx - d * 0.6, -h); ctx.quadraticCurveTo(mx + d * 0.9, 0, mx - d * 0.6, h); ctx.lineTo(2.5, h); ctx.closePath();
      ctx.fillStyle = wB; ctx.fill(); ctx.restore();
      ctx.globalAlpha = o.alpha ?? 1;
      ctx.beginPath(); ctx.moveTo(mx - d * 0.6, -h); ctx.quadraticCurveTo(mx + d * 0.9, 0, mx - d * 0.6, h);
      ctx.lineWidth = 0.15; ctx.strokeStyle = NAVY; ctx.stroke(); ctx.lineWidth = 0.08; ctx.strokeStyle = '#ff7eb6'; ctx.stroke();
      // springs: stretch/squash with the wall
      for (const sy of [-h + 0.22, h - 0.22]) {
        const xm = mx - d * 0.6 + d * 0.5 * (1 - Math.abs(sy) / h);
        zigzag(ctx, 0.62, sy, xm - 0.03, sy, 5, 0.09); ctx.lineWidth = 0.05; ctx.strokeStyle = '#6b7a99'; ctx.stroke();
        zigzag(ctx, xm + 0.03, sy, 2.38, sy, 5, 0.09); ctx.stroke();
      }
      rr(ctx, 0.5, -h, 2.0, h * 2, 0.35); ctx.lineWidth = OL; ctx.strokeStyle = NAVY; ctx.stroke();
      dropsAlong([[0, 0], [0.7, 0]]); dropsAlong([[2.3, 0], [3, 0]]);
      break;
    }
    case 'inductor': {
      const h = 0.78 + 0.35 * frac, R = 0.55 + 0.3 * frac;
      rr(ctx, 0.5, -h, 2.0, h * 2, 0.4); fillOl(ctx, shiny(ctx, '#a29bfe', -h, h));
      ctx.save(); ctx.translate(1.5, 0);
      circle(ctx, 0, 0, R); fillOl(ctx, '#f4fbff', 0.06);
      ctx.rotate(spin);
      spokes(ctx, 0, 0, R - 0.04, 6, 0, 0.14 + 0.05 * frac, '#6c5ce7');
      for (let k = 0; k < 6; k++) { const a = (k * TAU) / 6; circle(ctx, Math.cos(a) * (R - 0.08), Math.sin(a) * (R - 0.08), 0.09 + 0.06 * frac); fillOl(ctx, '#ffd32a', 0.04); }
      circle(ctx, 0, 0, 0.12); fillOl(ctx, '#ffffff', 0.05);
      ctx.restore();
      break;
    }
    case 'diode': case 'led': {
      rr(ctx, 0.65, -0.72, 1.7, 1.44, 0.3); fillOl(ctx, shiny(ctx, p.type === 'led' ? '#ff7979' : '#55efc4', -0.72, 0.72));
      ctx.fillStyle = '#eaf9ff'; ctx.fillRect(0.85, -0.38, 1.3, 0.76); ctx.lineWidth = 0.05; ctx.strokeStyle = NAVY; ctx.strokeRect(0.85, -0.38, 1.3, 0.76);
      // seat (inlet) and ball
      ctx.beginPath(); ctx.moveTo(0.85, -0.38); ctx.lineTo(1.1, -0.14); ctx.lineTo(1.1, 0.14); ctx.lineTo(0.85, 0.38); ctx.lineWidth = 0.07; ctx.strokeStyle = NAVY; ctx.stroke();
      const open = clamp(i / (p.type === 'led' ? 0.01 : 0.02), 0, 1);
      circle(ctx, 1.3 + open * 0.55, 0, 0.22); fillOl(ctx, '#ffd32a', 0.05);
      ctx.beginPath(); ctx.moveTo(2.12, -0.3); ctx.lineTo(2.12, 0.3); ctx.lineWidth = 0.06; ctx.setLineDash([0.08, 0.07]); ctx.strokeStyle = NAVY; ctx.stroke(); ctx.setLineDash([]);
      // arrow shows the allowed direction
      ctx.beginPath(); ctx.moveTo(1.35, -0.58); ctx.lineTo(1.75, -0.58); ctx.moveTo(1.6, -0.66); ctx.lineTo(1.75, -0.58); ctx.lineTo(1.6, -0.5);
      ctx.lineWidth = 0.07; ctx.strokeStyle = NAVY; ctx.stroke();
      if (p.type === 'led') {
        const b = rt?.b ?? 0;
        ctx.save(); ctx.scale(1 / CELL, 1 / CELL);
        glow(ctx, 1.5 * CELL, -1.0 * CELL, 62, 'rgba(255,70,70,A)', b);
        ctx.restore();
        ctx.beginPath(); ctx.arc(1.5, -0.95, 0.38, Math.PI, 0); ctx.lineTo(1.88, -0.72); ctx.lineTo(1.12, -0.72); ctx.closePath();
        fillOl(ctx, rt?.blown ? '#888' : mix('#8a1c1c', '#ff4757', clamp(b, 0, 1)), 0.06);
        if (b > 0.1) { circle(ctx, 1.4, -1.05, 0.08); ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fill(); }
      }
      dropsAlong([[0, 0], [3, 0]]);
      break;
    }
    case 'zener': {
      rr(ctx, 0.65, -0.78, 1.7, 1.56, 0.3); fillOl(ctx, shiny(ctx, '#fd79a8', -0.78, 0.78));
      ctx.fillStyle = '#eaf9ff'; ctx.fillRect(0.85, -0.45, 1.3, 0.9); ctx.lineWidth = 0.05; ctx.strokeStyle = NAVY; ctx.strokeRect(0.85, -0.45, 1.3, 0.9);
      const lift = rt?.blown ? 0.2 : clamp(ai / 0.05, 0, 1) * 0.28;
      zigzag(ctx, 1.5, -0.45, 1.5, -0.12 - lift, 4, 0.1); ctx.lineWidth = 0.06; ctx.strokeStyle = '#6b7a99'; ctx.stroke();
      rr(ctx, 1.2, -0.12 - lift, 0.6, 0.14, 0.05); fillOl(ctx, '#ffd32a', 0.04);
      dropsAlong([[0, 0], [3, 0]]);
      break;
    }
    case 'lamp': {
      const b = rt?.b ?? 0;
      ctx.save(); ctx.scale(1 / CELL, 1 / CELL);
      glow(ctx, 1.5 * CELL, -0.1 * CELL, 150, 'rgba(255,225,70,A)', rt?.blown ? 0 : b * 0.9);
      ctx.restore();
      rr(ctx, 1.1, 0.5, 0.8, 0.5, 0.12); fillOl(ctx, '#95a5a6', 0.05);
      circle(ctx, 1.5, -0.15, 0.98);
      fillOl(ctx, rt?.blown ? '#c9ced6' : mix('#e9f6ff', '#fff27a', clamp(b, 0, 1)));
      ctx.save(); circle(ctx, 1.5, -0.15, 0.94); ctx.clip();
      ctx.translate(1.5, -0.15); ctx.rotate(spin);
      spokes(ctx, 0, 0, 0.8, 6, 0, 0.12, '#38bdf8');
      for (let k = 0; k < 6; k++) { const a = (k * TAU) / 6; rr(ctx, Math.cos(a) * 0.62 - 0.16, Math.sin(a) * 0.62 - 0.1, 0.32, 0.2, 0.05); fillOl(ctx, '#0ea5e9', 0.04); }
      ctx.restore();
      circle(ctx, 1.5, -0.15, 0.12); fillOl(ctx, '#ffd32a', 0.05);
      if (rt?.blown) {
        ctx.beginPath(); ctx.moveTo(1.0, -0.7); ctx.lineTo(2.0, 0.4); ctx.moveTo(2.0, -0.7); ctx.lineTo(1.0, 0.4);
        ctx.lineWidth = 0.14; ctx.strokeStyle = '#e84118'; ctx.stroke();
      }
      dropsAlong([[0, 0], [1.1, 0.0]]); dropsAlong([[1.9, 0.0], [3, 0]]);
      break;
    }
    case 'motor': {
      circle(ctx, 1.5, 0, 0.95); fillOl(ctx, shiny(ctx, '#0abde3', -0.95, 0.95));
      circle(ctx, 1.5, 0, 0.72); fillOl(ctx, '#effbff', 0.06);
      ctx.save(); ctx.translate(1.5, 0); ctx.rotate(spin);
      for (let k = 0; k < 3; k++) {
        ctx.rotate(TAU / 3);
        ctx.beginPath(); ctx.ellipse(0.34, 0, 0.34, 0.16, 0, 0, TAU); fillOl(ctx, '#ff9f43', 0.05);
      }
      circle(ctx, 0, 0, 0.1); fillOl(ctx, '#ffd32a', 0.04);
      ctx.restore();
      break;
    }
    case 'switch': {
      const target = p.on ? 1 : 0;
      const cur = lerp(view.anim.get(p.id) ?? target, target, 1 - Math.exp(-dt * 14));
      view.anim.set(p.id, cur);
      if (cur < 0.5) { // closed gate across the pipe
        rr(ctx, 1.4, -0.4, 0.2, 0.8, 0.05); fillOl(ctx, '#c0392b', 0.05);
      }
      rr(ctx, 1.05, -0.38, 0.9, 0.76, 0.18); fillOl(ctx, shiny(ctx, '#74b9ff', -0.38, 0.38));
      ctx.beginPath(); ctx.moveTo(1.5, -0.38); ctx.lineTo(1.5, -0.7); ctx.lineWidth = 0.14; ctx.strokeStyle = NAVY; ctx.stroke();
      ctx.save(); ctx.translate(1.5, -0.72); ctx.rotate((1 - cur) * Math.PI / 2);
      rr(ctx, -0.55, -0.1, 1.1, 0.2, 0.1); fillOl(ctx, p.on ? '#2ecc71' : '#e74c3c', 0.05);
      ctx.restore();
      if (rt?.arc) {
        ctx.beginPath(); ctx.moveTo(1.2, -0.1); ctx.lineTo(1.4, -0.3); ctx.lineTo(1.5, 0); ctx.lineTo(1.65, -0.35); ctx.lineTo(1.8, -0.05);
        ctx.lineWidth = 0.09; ctx.strokeStyle = '#ffd32a'; ctx.stroke(); ctx.lineWidth = 0.03; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      if (p.on) dropsAlong([[0, 0], [3, 0]]);
      break;
    }
    case 'button': {
      const target = p.on ? 1 : 0;
      const cur = lerp(view.anim.get(p.id) ?? target, target, 1 - Math.exp(-dt * 20));
      view.anim.set(p.id, cur);
      if (cur < 0.5) { rr(ctx, 1.4, -0.35, 0.2, 0.7, 0.05); fillOl(ctx, '#c0392b', 0.05); }
      rr(ctx, 0.95, -0.38, 1.1, 0.76, 0.16); fillOl(ctx, shiny(ctx, '#fab1a0', -0.38, 0.38));
      ctx.beginPath(); ctx.moveTo(1.5, -0.38); ctx.lineTo(1.5, -0.5 + cur * 0.15);
      ctx.lineWidth = 0.14; ctx.strokeStyle = NAVY; ctx.stroke();
      ctx.beginPath(); ctx.ellipse(1.5, -0.62 + cur * 0.15, 0.42, 0.22, 0, 0, TAU); fillOl(ctx, p.on ? '#c0392b' : '#ff5252', 0.06);
      if (p.on) dropsAlong([[0, 0], [3, 0]]);
      break;
    }
    case 'nmos': {
      const vg = rt?.vg ?? 0;
      const open = clamp((vg - 2) / 3, 0, 1);
      // gate bladder
      const br = 0.18 + 0.2 * clamp(vg / 6, 0, 1);
      rr(ctx, 0.9, 0.45, 0.8, 1.1, 0.25); fillOl(ctx, 'rgba(210,240,255,0.95)', 0.06);
      circle(ctx, 1.3, 1, br); fillOl(ctx, pressureColor(tv(0), vmax), 0.05);
      // sliding gate plate that blocks the main channel
      const px = lerp(2.0, 1.25, open);
      ctx.beginPath(); ctx.moveTo(1.5, 1); ctx.lineTo(px, 1); ctx.lineWidth = 0.1; ctx.strokeStyle = NAVY; ctx.stroke();
      ctx.save(); ctx.beginPath(); ctx.rect(1.6, 0.8, 1.2, 0.4); ctx.clip();
      rr(ctx, px, 0.88, 0.9, 0.24, 0.05); fillOl(ctx, '#6c5ce7', 0.05);
      ctx.restore();
      const ph = (view.phase.get(p.id + ':body') ?? 0) + flowSpeed(i) * dt; view.phase.set(p.id + ':body', ph);
      ctx.save(); ctx.scale(1 / CELL, 1 / CELL);
      drawDroplets(ctx, [{ x: 3 * CELL, y: 0 }, { x: 2 * CELL, y: 0 }, { x: 2 * CELL, y: 2 * CELL }, { x: 3 * CELL, y: 2 * CELL }], ph, i, 22);
      ctx.restore();
      break;
    }
    case 'bjt': {
      const ib = rt?.i2 ?? 0;
      const open = clamp(Math.max(ib, 0) / 0.004, 0, 1);
      const wa = (view.anim.get(p.id + ':w') ?? 0) + Math.sqrt(Math.max(ib, 0)) * 260 * dt; view.anim.set(p.id + ':w', wa);
      rr(ctx, 0.9, 0.4, 0.8, 1.2, 0.25); fillOl(ctx, 'rgba(210,240,255,0.95)', 0.06);
      ctx.save(); ctx.translate(1.3, 1); ctx.rotate(wa);
      spokes(ctx, 0, 0, 0.27, 4, 0, 0.1, '#ff9f43'); ctx.restore();
      const px = lerp(2.0, 1.25, open);
      ctx.beginPath(); ctx.moveTo(1.6, 1); ctx.lineTo(px + 0.2, 1); ctx.lineWidth = 0.1; ctx.strokeStyle = NAVY; ctx.stroke();
      ctx.save(); ctx.beginPath(); ctx.rect(1.6, 0.8, 1.2, 0.4); ctx.clip();
      rr(ctx, px, 0.88, 0.9, 0.24, 0.05); fillOl(ctx, '#5f27cd', 0.05);
      ctx.restore();
      dropsPath(':c', [[3, 0], [2, 0], [2, 2], [3, 2]], i);
      dropsPath(':b', [[0, 1], [0.9, 1]], ib);
      break;
    }
    case 'transformer': {
      const N = val.value, rL = 0.85 / (1 + N), rR = (0.85 * N) / (1 + N);
      rr(ctx, 0.6, -0.4, 1.8, 2.8, 0.3); fillOl(ctx, shiny(ctx, '#b2bec3', -0.4, 2.4));
      const cxL = 0.65 + rL, cxR = cxL + rL + rR;
      const tooth = (r: number) => Math.max(8, Math.round(r * 26));
      const gear = (cx: number, r: number, ang: number, col: string) => {
        const n = tooth(r); ctx.beginPath();
        for (let k = 0; k < n * 2; k++) { const a = ang + (k * Math.PI) / n, rad = k % 2 ? r * 0.8 : r; ctx.lineTo(cx + Math.cos(a) * rad, 1 + Math.sin(a) * rad); }
        ctx.closePath(); fillOl(ctx, col, 0.04); circle(ctx, cx, 1, r * 0.3); fillOl(ctx, '#fff', 0.04);
      };
      gear(cxL, rL, spin, '#ff9f43');
      gear(cxR, rR, -spin * (rL / rR) + Math.PI / tooth(rR), '#48dbfb');
      for (const [x, y] of [[0.8, 0.15], [2.2, 0.15]]) { circle(ctx, x, y, 0.06); ctx.fillStyle = NAVY; ctx.fill(); }
      dropsPath(':p1', [[0, 0], [0.6, 0]], i); dropsPath(':p2', [[0.6, 2], [0, 2]], i);
      dropsPath(':s1', [[3, 0], [2.4, 0]], rt?.i2 ?? 0); dropsPath(':s2', [[2.4, 2], [3, 2]], rt?.i2 ?? 0);
      break;
    }
    case 'voltmeter': {
      const full = val.value;
      circle(ctx, 1.5, -0.15, 0.98); fillOl(ctx, shiny(ctx, '#00cec9', -1.1, 0.8));
      circle(ctx, 1.5, -0.15, 0.8); fillOl(ctx, '#f9fffe', 0.05);
      for (let k = 0; k <= 10; k++) {
        const a = Math.PI * (0.8 + 1.4 * (k / 10)); ctx.beginPath();
        ctx.moveTo(1.5 + Math.cos(a) * 0.62, -0.15 + Math.sin(a) * 0.62); ctx.lineTo(1.5 + Math.cos(a) * 0.74, -0.15 + Math.sin(a) * 0.74);
        ctx.lineWidth = 0.04; ctx.strokeStyle = NAVY; ctx.stroke();
      }
      const na = Math.PI * (0.8 + 1.4 * clamp(Math.abs(v) / full, 0, 1));
      ctx.beginPath(); ctx.moveTo(1.5, -0.15); ctx.lineTo(1.5 + Math.cos(na) * 0.68, -0.15 + Math.sin(na) * 0.68);
      ctx.lineWidth = 0.07; ctx.strokeStyle = '#e84118'; ctx.stroke(); circle(ctx, 1.5, -0.15, 0.08); fillOl(ctx, NAVY, 0.02);
      break;
    }
    case 'ammeter': {
      rr(ctx, 0.7, -0.55, 1.6, 1.1, 0.3); fillOl(ctx, shiny(ctx, '#00b894', -0.55, 0.55));
      circle(ctx, 1.1, 0, 0.32); fillOl(ctx, '#effffb', 0.05);
      ctx.save(); ctx.translate(1.1, 0); ctx.rotate(spin); spokes(ctx, 0, 0, 0.27, 4, 0, 0.1, '#0984e3'); ctx.restore();
      rr(ctx, 1.5, -0.3, 0.7, 0.6, 0.1); fillOl(ctx, '#1b2a4e', 0.04);
      dropsAlong([[0, 0], [0.8, 0]]); dropsAlong([[2.2, 0], [3, 0]]);
      break;
    }
  }
  ctx.restore();

  // ---- readouts (unrotated, in pixels) ----
  if (o.hideReadouts) return;
  const center = def.terms.reduce((s, t) => { const [rx, ry] = rotPt(t.x, t.y, p.rot); return [s[0] + rx / def.terms.length, s[1] + ry / def.terms.length]; }, [0, 0]);
  const cx = (p.x + center[0]) * CELL, cy = (p.y + center[1]) * CELL;
  const vertical = p.rot % 2 === 1;
  const lx = cx + (vertical ? 52 : 0), ly = cy + (vertical ? 0 : p.type === 'nmos' ? 0 : 50);
  let label = val.label;
  if (p.type === 'rheostat') label = fmtSI(20 + 480 * (p.dial ?? 0.5), 'Ω', 3);
  if (p.type === 'switch' || p.type === 'button') label = p.on ? (p.type === 'switch' ? 'OPEN TAP · ON' : 'PRESSED') : (p.type === 'switch' ? 'SHUT · OFF' : 'press me');
  if (p.type === 'voltmeter') label = `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)} V`;
  if (p.type === 'ammeter') label = fmtSI(i, 'A', 3);
    if ((p.type === 'lamp' || p.type === 'led' || p.type === 'zener') && rt?.blown) label = 'BURNT OUT!';
  if (p.type !== 'nmos' && p.type !== 'bjt') pill(ctx, label, lx, ly + (p.type === 'transformer' ? 16 : 0), rt?.blown ? '#ff4757' : '#fff', rt?.blown ? '#fff' : NAVY);
  if (p.type === 'pump' || p.type === 'acpump') {
    const t0 = termWorld(p, 0), t1 = termWorld(p, 1);
    const off = (t: { x: number; y: number }, o: { x: number; y: number }) => ({ x: t.x * CELL + Math.sign(t.x - o.x) * 0 + (vertical ? -17 : 0), y: t.y * CELL + (vertical ? 0 : -17) });
    if (p.type === 'pump') { sign(ctx, '+', off(t0, t1), '#ff4757'); sign(ctx, '−', off(t1, t0), '#2f7bff'); }
  }
  // ---- polarity markers: only parts that care which way round they go are labelled ----
  const MARKS: Record<string, [string, string][]> = {
    diode: [['in', '#ff4757'], ['out', '#2f7bff']], led: [['in', '#ff4757'], ['out', '#2f7bff']], zener: [['in', '#ff4757'], ['out', '#2f7bff']],
    voltmeter: [['+', '#ff4757'], ['−', '#2f7bff']], ammeter: [['in', '#ff4757'], ['out', '#2f7bff']],
    bjt: [['B', NAVY], ['C', NAVY], ['E', NAVY]], nmos: [['G', NAVY], ['D', NAVY], ['S', NAVY]],
    transformer: [['•', NAVY], ['', NAVY], ['•', NAVY], ['', NAVY]],
  };
  const mk = MARKS[p.type];
  if (mk) {
    const T = def.terms.map((_, ti) => termWorld(p, ti));
    const cen = { x: T.reduce((a, t) => a + t.x, 0) / T.length, y: T.reduce((a, t) => a + t.y, 0) / T.length };
    mk.forEach(([txt, col], ti) => {
      if (!txt) return;
      const t = T[ti]; let dx: number, dy: number;
      if (T.length === 2) { dx = vertical ? -20 : 0; dy = vertical ? 0 : -19; }
      else { const ex = t.x - cen.x, ey = t.y - cen.y; if (Math.abs(ex) >= Math.abs(ey)) { dx = Math.sign(ex) * 20; dy = 0; } else { dx = 0; dy = Math.sign(ey) * 19; } }
      sign(ctx, txt, { x: t.x * CELL + dx, y: t.y * CELL + dy }, col, txt === '•' ? 26 : txt.length > 1 ? 13 : 16);
    });
  }
}

function sign(ctx: CanvasRenderingContext2D, s: string, at: { x: number; y: number }, col: string, size = 22) {
  ctx.font = `900 ${size}px Fredoka, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 5; ctx.strokeStyle = '#fff'; ctx.strokeText(s, at.x, at.y); ctx.fillStyle = col; ctx.fillText(s, at.x, at.y);
}
export function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, bg = '#fff', fg = NAVY, size = 13) {
  ctx.font = `600 ${size}px Fredoka, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 14, h = size + 7;
  rr(ctx, x - w / 2, y - h / 2, w, h, h / 2); ctx.fillStyle = bg; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = NAVY; ctx.stroke();
  ctx.fillStyle = fg; ctx.fillText(text, x, y + 0.5);
}

export function drawTerminals(ctx: CanvasRenderingContext2D, board: Board, hot?: { part: string; term: number } | null, warn?: Set<string>, now = 0) {
  const used = new Set<string>();
  for (const w of board.wires) { used.add(`${w.a.part}:${w.a.term}`); used.add(`${w.b.part}:${w.b.term}`); }
  const seen = new Map<string, number>();
  for (const p of board.parts) PARTS[p.type].terms.forEach((_, ti) => { const t = termWorld(p, ti), k = `${t.x},${t.y}`; seen.set(k, (seen.get(k) ?? 0) + 1); });
  for (const p of board.parts) {
    PARTS[p.type].terms.forEach((_, ti) => {
      const t = termWorld(p, ti), x = t.x * CELL, y = t.y * CELL;
      const isHot = hot && hot.part === p.id && hot.term === ti;
      const joined = used.has(`${p.id}:${ti}`) || (seen.get(`${t.x},${t.y}`) ?? 0) > 1;
      if (warn?.has(`${p.id}:${ti}`) && !joined) {
        const k = 0.5 + 0.5 * Math.sin(now / 220);
        circle(ctx, x, y, 12 + 5 * k); ctx.lineWidth = 3; ctx.strokeStyle = `rgba(255,140,0,${0.95 - 0.5 * k})`; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
      }
      circle(ctx, x, y, isHot ? 11 : 8); ctx.fillStyle = isHot ? '#ffd32a' : joined ? '#2ecc71' : '#fff'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = NAVY; ctx.stroke();
    });
  }
}

/** Small preview picture of one part (tray and codex). */
export function renderIcon(type: string, variant: number, w = 96, h = 64): HTMLCanvasElement {
  const cv = document.createElement('canvas'); const dpr = 2;
  cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
  const ctx = cv.getContext('2d')!;
  const def = PARTS[type]; const b = def.bounds;
  const s = Math.min((w - 6) / (b.x1 - b.x0), (h - 6) / (b.y1 - b.y0));
  ctx.scale(dpr, dpr);
  ctx.translate(w / 2 - s * (b.x0 + b.x1) / 2, h / 2 - s * (b.y0 + b.y1) / 2);
  ctx.scale(s / CELL, s / CELL);
  const inst: PartInst = { id: 'icon', type, variant, x: 0, y: 0, rot: 0, on: type === 'switch' ? false : undefined };
  drawPart(ctx, inst, newView(), 0, { hideReadouts: true });
  return cv;
}

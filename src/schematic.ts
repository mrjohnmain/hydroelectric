// Live circuit diagram: the same circuit as the board, drawn with standard
// electronics symbols. It follows every change (parts, pipes, taps, dials) in real time.
import { Board, PartInst, PARTS, termWorld, partBounds, rotPt, fmtSI } from './parts';
import { Circuit } from './circuit';
import { routeOf, pressureColor, NAVY } from './render';

const PREFIX: Record<string, string> = {
  pump: 'BT', acpump: 'AC', resistor: 'R', rheostat: 'RV', capacitor: 'C', inductor: 'L', transformer: 'T', diode: 'D', led: 'LED',
  zener: 'DZ', lamp: 'LP', motor: 'M', switch: 'SW', button: 'PB', bjt: 'Q', nmos: 'Q', voltmeter: 'V', ammeter: 'A',
};

export function designators(board: Board): Map<string, string> {
  const n = new Map<string, number>(), out = new Map<string, string>();
  for (const p of board.parts) { const k = PREFIX[p.type]; n.set(k, (n.get(k) ?? 0) + 1); out.set(p.id, k + n.get(k)); }
  return out;
}

const TAU = Math.PI * 2;

/** Draw one symbol in local grid coordinates (terminal 0 at the origin, facing +x). */
function symbol(ctx: CanvasRenderingContext2D, p: PartInst, rt: { v: number; i: number; b: number; blown: boolean } | undefined, V: (i: number) => number) {
  const line = (...pts: number[]) => { ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]); ctx.stroke(); };
  const circ = (x: number, y: number, r: number, fill?: string) => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); if (fill) { ctx.fillStyle = fill; ctx.fill(); } ctx.stroke(); };
  const leads = (a = 0.8, b = 2.2) => { line(0, 0, a, 0); line(b, 0, 3, 0); };
  const b = rt?.b ?? 0;
  switch (p.type) {
    case 'pump': leads(1.3, 1.7); line(1.3, -0.55, 1.3, 0.55); line(1.7, -0.3, 1.7, 0.3); break;
    case 'acpump': leads(0.9, 2.1); circ(1.5, 0, 0.6); ctx.beginPath(); ctx.moveTo(1.1, 0); ctx.bezierCurveTo(1.25, -0.5, 1.4, -0.5, 1.5, 0); ctx.bezierCurveTo(1.6, 0.5, 1.75, 0.5, 1.9, 0); ctx.stroke(); break;
    case 'resistor': case 'rheostat': {
      leads(0.7, 2.3); ctx.beginPath(); ctx.moveTo(0.7, 0);
      for (let k = 0; k < 6; k++) ctx.lineTo(0.7 + (k + 0.5) * (1.6 / 6), k % 2 ? 0.28 : -0.28);
      ctx.lineTo(2.3, 0); ctx.stroke();
      if (p.type === 'rheostat') { line(0.9, 0.6, 2.1, -0.6); line(1.8, -0.6, 2.1, -0.6, 2.1, -0.3); }
      break;
    }
    case 'capacitor': leads(1.35, 1.65); line(1.35, -0.5, 1.35, 0.5); line(1.65, -0.5, 1.65, 0.5); break;
    case 'inductor': {
      leads(0.7, 2.3); ctx.beginPath();
      for (let k = 0; k < 4; k++) { ctx.moveTo(0.7 + k * 0.4, 0); ctx.arc(0.9 + k * 0.4, 0, 0.2, Math.PI, 0); }
      ctx.stroke(); break;
    }
    case 'diode': case 'led': case 'zener': {
      leads(1.2, 1.8);
      ctx.beginPath(); ctx.moveTo(1.2, -0.4); ctx.lineTo(1.2, 0.4); ctx.lineTo(1.8, 0); ctx.closePath();
      if (p.type === 'led') { ctx.fillStyle = `rgba(255,${Math.round(200 - 140 * Math.min(1, b))},60,${Math.min(1, b) * 0.9})`; ctx.fill(); }
      else if ((rt?.i ?? 0) > 0.002) { ctx.fillStyle = 'rgba(46,204,113,.45)'; ctx.fill(); }
      ctx.stroke();
      if (p.type === 'zener') line(1.65, -0.4, 1.8, -0.4, 1.8, 0.4, 1.95, 0.4); else line(1.8, -0.4, 1.8, 0.4);
      if (p.type === 'led') { line(1.3, -0.55, 1.6, -0.9); line(1.5, -0.45, 1.8, -0.8); line(1.6, -0.9, 1.45, -0.85, 1.6, -0.9, 1.55, -0.75); }
      break;
    }
    case 'lamp': {
      leads(0.9, 2.1); circ(1.5, 0, 0.6, rt?.blown ? '#ccc' : `rgba(255,220,60,${Math.min(1, b) * 0.9})`);
      line(1.08, -0.42, 1.92, 0.42); line(1.92, -0.42, 1.08, 0.42); break;
    }
    case 'motor': leads(0.9, 2.1); circ(1.5, 0, 0.6, `rgba(10,189,227,${Math.min(0.5, Math.abs(rt?.i ?? 0) * 3)})`); line(1.2, 0.2, 1.2, -0.2, 1.5, 0.05, 1.8, -0.2, 1.8, 0.2); break;
    case 'voltmeter': leads(0.9, 2.1); circ(1.5, 0, 0.6); line(1.28, -0.2, 1.5, 0.25, 1.72, -0.2); break;
    case 'ammeter': leads(0.9, 2.1); circ(1.5, 0, 0.6); line(1.28, 0.25, 1.5, -0.25, 1.72, 0.25); line(1.37, 0.07, 1.63, 0.07); break;
    case 'switch': case 'button': {
      const on = !!p.on;
      line(0, 0, 0.8, 0); line(2.2, 0, 3, 0); circ(0.8, 0, 0.07, '#fff'); circ(2.2, 0, 0.07, '#fff');
      if (p.type === 'switch') { if (on) line(0.8, 0, 2.2, 0); else line(0.8, 0, 2.05, -0.55); }
      else { line(1.5, on ? -0.12 : -0.4, 1.5, -0.75); line(1.1, on ? -0.12 : -0.4, 1.9, on ? -0.12 : -0.4); line(0.8, 0, 1.1, 0); line(1.9, 0, 2.2, 0); }
      break;
    }
    case 'bjt': {
      circ(1.7, 1, 0.8);
      line(0, 1, 1.15, 1); line(1.15, 0.55, 1.15, 1.45);
      line(1.15, 0.8, 2.2, 0.3, 2.2, 0); line(2.2, 0, 3, 0);
      line(1.15, 1.2, 2.2, 1.7, 2.2, 2); line(2.2, 2, 3, 2);
      ctx.beginPath(); ctx.moveTo(2.2, 1.7); ctx.lineTo(1.9, 1.68); ctx.lineTo(2.05, 1.42); ctx.closePath(); ctx.fillStyle = NAVY; ctx.fill();
      break;
    }
    case 'nmos': {
      circ(1.8, 1, 0.8);
      line(0, 1, 0.95, 1); line(0.95, 0.5, 0.95, 1.5);
      line(1.2, 0.5, 1.2, 0.75); line(1.2, 0.85, 1.2, 1.15); line(1.2, 1.25, 1.2, 1.5);
      line(1.2, 0.62, 2.3, 0.62, 2.3, 0); line(2.3, 0, 3, 0);
      line(1.2, 1.38, 2.3, 1.38, 2.3, 2); line(2.3, 2, 3, 2); line(1.2, 1, 2.3, 1, 2.3, 1.38);
      ctx.beginPath(); ctx.moveTo(1.2, 1); ctx.lineTo(1.45, 0.9); ctx.lineTo(1.45, 1.1); ctx.closePath(); ctx.fillStyle = NAVY; ctx.fill();
      break;
    }
    case 'transformer': {
      line(0, 0, 0.9, 0); line(0, 2, 0.9, 2); line(3, 0, 2.1, 0); line(3, 2, 2.1, 2);
      ctx.beginPath(); for (let k = 0; k < 4; k++) { ctx.moveTo(0.9, k * 0.5); ctx.arc(0.9, k * 0.5 + 0.25, 0.25, -Math.PI / 2, Math.PI / 2, true); } ctx.stroke();
      ctx.beginPath(); for (let k = 0; k < 4; k++) { ctx.moveTo(2.1, k * 0.5); ctx.arc(2.1, k * 0.5 + 0.25, 0.25, -Math.PI / 2, Math.PI / 2, false); } ctx.stroke();
      line(1.4, -0.1, 1.4, 2.1); line(1.6, -0.1, 1.6, 2.1);
      ctx.fillStyle = NAVY; for (const [x, y] of [[0.45, 0.25], [2.55, 0.25]]) { ctx.beginPath(); ctx.arc(x, y, 0.07, 0, TAU); ctx.fill(); }
      break;
    }
  }
  void V;
}

export function drawSchematic(canvas: HTMLCanvasElement, board: Board, circuit: Circuit) {
  const cssW = canvas.clientWidth || 340, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!board.parts.length) { size(canvas, cssW, 90, dpr); const c = canvas.getContext('2d')!; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.fillStyle = '#fff'; c.fillRect(0, 0, cssW, 90); c.fillStyle = '#6b7a99'; c.font = '14px Fredoka, system-ui, sans-serif'; c.textAlign = 'center'; c.fillText('Place some parts to see the diagram', cssW / 2, 48); return; }

  // fit to what has been built
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const p of board.parts) { PARTS[p.type].terms.forEach((_, i) => { const t = termWorld(p, i); grow(t.x, t.y); }); const b = partBounds(p); grow(b.x0 + 0.3, b.y0 + 0.3); grow(b.x1 - 0.3, b.y1 - 0.3); }
  const routes = board.wires.map(w => ({ w, r: routeOf(board, w) }));
  for (const { r } of routes) for (const q of r) grow(q.x, q.y);
  const padL = 1.7, padR = 3.4, padY = 1.4, gw = x1 - x0 + padL + padR, gh = y1 - y0 + padY * 2;
  const s = Math.min(cssW / gw, 44), cssH = Math.max(110, Math.min(560, gh * s));
  size(canvas, cssW, cssH, dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cssW, cssH);
  const ox = (cssW - gw * s) / 2 + (padL - 0) * s - x0 * s, oy = (cssH - (y1 - y0) * s) / 2 - y0 * s;
  const des = designators(board);
  const vmax = circuit.vmax;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // wires: ink line with a thin pressure-coloured core so you can see where the pressure is
  const W = (px: number, py: number) => [ox + px * s, oy + py * s] as const;
  for (const { w, r } of routes) {
    ctx.beginPath(); r.forEach((q, k) => { const [x, y] = W(q.x, q.y); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.strokeStyle = NAVY; ctx.lineWidth = 2.6; ctx.stroke();
    ctx.strokeStyle = pressureColor(circuit.termV(w.a.part, w.a.term), vmax); ctx.lineWidth = 1.1; ctx.stroke();
  }
  // junction dots (3 or more things meet) and open ends
  const count = new Map<string, number>(), hasTerm = new Set<string>();
  const key = (x: number, y: number) => `${x},${y}`;
  for (const p of board.parts) PARTS[p.type].terms.forEach((_, i) => { const t = termWorld(p, i); hasTerm.add(key(t.x, t.y)); count.set(key(t.x, t.y), (count.get(key(t.x, t.y)) ?? 0) + 1); });
  for (const { r } of routes) for (const q of [r[0], r[r.length - 1]]) count.set(key(q.x, q.y), (count.get(key(q.x, q.y)) ?? 0) + 1);
  for (const [k, n] of count) {
    const [gx, gy] = k.split(',').map(Number), [x, y] = W(gx, gy);
    if (n >= 3) { ctx.beginPath(); ctx.arc(x, y, 3.6, 0, TAU); ctx.fillStyle = NAVY; ctx.fill(); }
    else if (n === 1 && hasTerm.has(k)) { ctx.beginPath(); ctx.arc(x, y, 3, 0, TAU); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1.6; ctx.strokeStyle = NAVY; ctx.stroke(); }
  }

  // parts
  for (const p of board.parts) {
    const rt = circuit.rt.get(p.id);
    ctx.save(); ctx.translate(ox + p.x * s, oy + p.y * s); ctx.rotate((p.rot * Math.PI) / 2); ctx.scale(s, s);
    ctx.strokeStyle = NAVY; ctx.lineWidth = 2.4 / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    symbol(ctx, p, rt, i => circuit.termV(p.id, i));
    ctx.restore();
  }
  // labels (always upright)
  const fs = Math.max(10, Math.min(14, s * 0.36));
  ctx.font = `600 ${fs}px Fredoka, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const p of board.parts) {
    const def = PARTS[p.type], rt = circuit.rt.get(p.id);
    const three = def.terms.length > 2;
    const [lx, ly] = rotPt(three ? 1.5 : 1.5, three ? -0.45 : -0.95, p.rot);
    const [px, py] = W(p.x + lx, p.y + ly);
    let val = def.variants[p.variant]?.label ?? '';
    if (p.type === 'rheostat') val = fmtSI(20 + 480 * (p.dial ?? 0.5), 'Ω', 3);
    if (['diode', 'led', 'lamp', 'motor', 'switch', 'button', 'bjt', 'nmos', 'ammeter', 'voltmeter'].includes(p.type)) val = '';
    if (p.type === 'lamp') val = '6 V';
    if (p.type === 'voltmeter') val = `${fmtSI(Math.abs(rt?.v ?? 0), 'V', 3)}`;
    if (p.type === 'ammeter') val = `${fmtSI(Math.abs(rt?.i ?? 0), 'A', 3)}`;
    if (p.type === 'switch' || p.type === 'button') val = p.on ? 'closed' : 'open';
    const text = `${des.get(p.id)}${val ? ' ' + val : ''}`;
    const w = ctx.measureText(text).width + 8;
    // beside vertical parts, above horizontal ones; text never sits on top of the symbol
    const side = !three && p.rot % 2 ? Math.sign(lx) : 0;
    const cx = px + side * (w / 2 + 2);
    ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.fillRect(cx - w / 2, py - fs / 2 - 2, w, fs + 4);
    ctx.fillStyle = rt?.blown ? '#e84118' : NAVY; ctx.fillText(text, cx, py);
  }
  // polarity marks on supplies
  ctx.font = `700 ${fs + 2}px system-ui, sans-serif`;
  for (const p of board.parts) if (p.type === 'pump') {
    const t0 = termWorld(p, 0), t1 = termWorld(p, 1);
    const [ax, ay] = W(t0.x, t0.y), [bx, by] = W(t1.x, t1.y);
    ctx.fillStyle = '#e84118'; ctx.fillText('+', ax + (p.rot % 2 ? -10 : 0), ay + (p.rot % 2 ? 0 : -10));
    ctx.fillStyle = '#2f7bff'; ctx.fillText('−', bx + (p.rot % 2 ? -10 : 0), by + (p.rot % 2 ? 0 : -10));
  }
}

function size(c: HTMLCanvasElement, w: number, h: number, dpr: number) {
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
  c.style.height = h + 'px';
}

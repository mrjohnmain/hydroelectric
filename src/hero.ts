// The little live circuit on the landing page: a pump, a tap and a lamp, simulated with the same
// engine as the game and drawn with the same cartoon renderer.
import { Board, PartInst, CELL } from './parts';
import { Circuit } from './circuit';
import { newView, drawWire, drawPart, drawTerminals } from './render';

const W_CELLS = 16, H_CELLS = 6.5, TAP_PERIOD = 3;

export function heroBoard(): Board {
  const mk = (id: string, type: string, x: number, y: number, rot: number, variant = 0): PartInst => ({ id, type, variant, x, y, rot });
  return {
    parts: [mk('pump', 'pump', 2, 2, 1, 1), mk('tap', 'switch', 6, 2, 0), mk('lamp', 'lamp', 13, 2, 1)],
    wires: [
      { id: 'w1', a: { part: 'pump', term: 0 }, b: { part: 'tap', term: 0 } },
      { id: 'w2', a: { part: 'tap', term: 1 }, b: { part: 'lamp', term: 0 } },
      { id: 'w3', a: { part: 'lamp', term: 1 }, b: { part: 'pump', term: 1 } },
    ],
  };
}

/** Start the animation; returns a function that stops it. Respects "reduce motion" by drawing one still frame. */
export function startHero(canvas: HTMLCanvasElement): () => void {
  const board = heroBoard(), circuit = new Circuit(board), view = newView();
  view.circuit = circuit;
  const tap = board.parts[1];
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};   // no canvas support: the page just shows without the animation

  const paint = (dt: number) => {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth || 640;
    const px = Math.round(w * dpr), py = Math.round((w * H_CELLS) / W_CELLS * dpr);
    if (canvas.width !== px) canvas.width = px;
    if (canvas.height !== py) canvas.height = py;
    const s = canvas.width / (W_CELLS * CELL);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    for (const wi of board.wires) drawWire(ctx, board, wi, view, 'normal', dt);
    for (const p of board.parts) drawPart(ctx, p, view, dt);
    drawTerminals(ctx, board);
  };

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    tap.on = true; circuit.advance(1.5); paint(0);
    return () => {};
  }

  let raf = 0, last = 0, t = 0, running = true;
  const frame = (now: number) => {
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now; t += dt; view.time += dt;
    tap.on = Math.floor((t + 1) / TAP_PERIOD) % 2 === 1;   // shut for the first moments, then open, shut, open…
    circuit.advance(dt);
    paint(dt);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return () => { running = false; cancelAnimationFrame(raf); };
}

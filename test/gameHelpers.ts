// DOM scaffolding and event helpers for driving a Game headlessly.
import { vi } from 'vitest';
import { Game } from '../src/game';
import { Level, SANDBOX } from '../src/levels';
import { CELL, termWorld, PartInst } from '../src/parts';

const rect = (w: number, h: number) => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0, toJSON() { return {}; } });

/** Everything drawn on a canvas, so tests can look for text. */
export interface Recorder { texts: string[]; calls: number }
const recorders = new WeakMap<object, Recorder>();
export const recorderOf = (c: HTMLCanvasElement) => recorders.get(c)!;

export function installRecordingContext() {
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const rec: Recorder = { texts: [], calls: 0 };
    recorders.set(this, rec);
    const grad = { addColorStop() {} };
    const state: Record<string, unknown> = {};
    return new Proxy(state, {
      get(t, k: string) {
        if (k in t) return t[k];
        if (k === 'measureText') return (s: string) => ({ width: String(s).length * 7 });
        if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
        return (...a: unknown[]) => { rec.calls++; if (k === 'fillText') rec.texts.push(String(a[0])); };
      },
      set(t, k: string, v) { t[k] = v; return true; },
    });
  } as never);
}

export interface Rig {
  g: Game; canvas: HTMLCanvasElement; wrap: HTMLElement; tip: HTMLElement; ov: HTMLElement;
  cfg: { wrapW: number; tipW: number; rectW: number; rectH: number };
  changes: () => number;
}

export function mkGame(level: Level = SANDBOX): Rig {
  const wrap = document.createElement('div'), canvas = document.createElement('canvas'), tip = document.createElement('div');
  wrap.append(canvas, tip); document.body.append(wrap);
  const cfg = { wrapW: 960, tipW: 100, rectW: 960, rectH: 560 };
  canvas.getBoundingClientRect = () => rect(cfg.rectW, cfg.rectH) as DOMRect;
  wrap.getBoundingClientRect = () => rect(960, 560) as DOMRect;
  Object.defineProperty(canvas, 'clientWidth', { get: () => cfg.rectW });
  Object.defineProperty(wrap, 'clientWidth', { get: () => cfg.wrapW });
  Object.defineProperty(tip, 'offsetWidth', { get: () => cfg.tipW });
  for (const k of ['scrollLeft', 'scrollTop']) Object.defineProperty(wrap, k, { value: 0, writable: true });
  const g = new Game(canvas, tip);
  let n = 0;
  const prev = g.onChange; g.onChange = () => { n++; prev(); };
  g.loadLevel(level);
  return { g, canvas, wrap, tip, ov: wrap.querySelector('.pbtns') as HTMLElement, cfg, changes: () => n };
}

export const pe = (el: Element | Window, type: string, x: number, y: number, init: PointerEventInit = {}) =>
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, ...init }));

/** Pointer helpers working in pixel coordinates of the 960x560 canvas. */
export function pointer(r: Rig) {
  return {
    down: (x: number, y: number, init?: PointerEventInit) => pe(r.canvas, 'pointerdown', x, y, init),
    move: (x: number, y: number, init?: PointerEventInit) => pe(r.canvas, 'pointermove', x, y, init),
    up: (x: number, y: number, init?: PointerEventInit) => pe(r.canvas, 'pointerup', x, y, init),
    drag(x0: number, y0: number, x1: number, y1: number, init?: PointerEventInit) {
      this.down(x0, y0, init); this.move((x0 + x1) / 2, (y0 + y1) / 2, init); this.move(x1, y1, init); this.up(x1, y1, init);
    },
  };
}

/** Pixel position of a part's connector. */
export const termPx = (p: PartInst, ti: number) => { const t = termWorld(p, ti); return { x: t.x * CELL, y: t.y * CELL }; };

type Priv = { frame(now: number): void };
let clock = 1000;
/** Run the main loop for n frames of dtMs each, without a real requestAnimationFrame. */
export function tick(g: Game, n = 1, dtMs = 50) { for (let k = 0; k < n; k++) { clock += dtMs; (g as unknown as Priv).frame(clock); } }
export const priv = (g: Game) => g as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Wire two connectors ("part.term") by dragging between them with the pointer. */
export function connect(r: Rig, a: string, b: string) {
  const [pa, ta] = a.split('.'), [pb, tb] = b.split('.');
  const A = termPx(r.g.board.parts.find(p => p.id === pa)!, +ta), B = termPx(r.g.board.parts.find(p => p.id === pb)!, +tb);
  pointer(r).drag(A.x, A.y, B.x, B.y);
}

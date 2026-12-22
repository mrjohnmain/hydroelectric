// Browser APIs that jsdom does not provide, so the canvas / pointer code can run headlessly.
import { beforeEach, vi } from 'vitest';

/** A 2D context that accepts every drawing call and remembers nothing. */
export function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const state: Record<string, unknown> = {};
  return new Proxy(state, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s: string) => ({ width: String(s).length * 7 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
      return () => {};
    },
    set(t, k: string, v) { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
}

HTMLCanvasElement.prototype.getContext = function () { return fakeContext(); } as never;

if (!('PointerEvent' in window)) {
  class PE extends MouseEvent {
    pointerId: number; pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? 'mouse'; }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PE;
}
Element.prototype.setPointerCapture = Element.prototype.setPointerCapture ?? (() => {});
Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? (() => {});
window.scrollTo = (() => {}) as never;
window.matchMedia = window.matchMedia ?? ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never;
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
vi.spyOn(window, 'confirm').mockImplementation(() => true);
vi.spyOn(window, 'alert').mockImplementation(() => {});

/** Plain in-memory Storage (Node's own experimental localStorage would otherwise get in the way). */
class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  [name: string]: unknown;
}
const store = new MemStorage();
for (const t of [globalThis, window] as object[]) Object.defineProperty(t, 'localStorage', { value: store, configurable: true, writable: true });

beforeEach(() => { store.clear(); });

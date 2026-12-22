import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import { LEVELS, boardFrom, Level } from '../src/levels';

const html = readFileSync(resolve(__dirname, '../play/index.html'), 'utf8');
export const BODY = html.match(/<body>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, '');

export interface BootOpts { search?: string; width?: number; ls?: Record<string, string> }

/** Mount index.html's body and import main.ts afresh (it wires everything at import time). */
export async function boot(o: BootOpts = {}) {
  document.body.innerHTML = BODY;
  vi.resetModules();
  localStorage.clear();
  for (const [k, v] of Object.entries(o.ls ?? {})) localStorage.setItem(k, v);
  history.replaceState(null, '', '/' + (o.search ?? ''));
  Object.defineProperty(window, 'innerWidth', { value: o.width ?? 1200, configurable: true, writable: true });
  await import('../src/main');
}

export const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
export const qa = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
export const click = (el: Element | null) => { if (!el) throw new Error('missing element'); (el as HTMLElement).click(); };
export const shown = () => document.querySelector('.screen.show')!.id.replace('screen-', '');
export const modalText = () => q('#modal-root').textContent ?? '';
export const modalBtn = (label: string) => qa('#modal-root button').find(b => b.textContent!.includes(label))!;
export const lvlCard = (id: number) => q(`.lvl[data-id="${id}"]`);
export const ptr = (type: string, x: number, y: number, o: PointerEventInit = {}) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, pointerType: 'mouse', ...o });

/** Give the board canvas its natural 24x14 cell (40 px) size. */
export function sizeBoard() {
  const rect = () => ({ left: 0, top: 0, right: 960, bottom: 560, width: 960, height: 560, x: 0, y: 0, toJSON() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(rect as never);
}

/** Run the fake clock in frame-sized steps. */
export function advance(ms: number) { for (let t = 0; t < ms; t += 100) vi.advanceTimersByTime(100); }

/** A saved board for a level: its reference solution (optionally with extras and past failures). */
export function savedBoard(level: Level, o: { extra?: object[]; failedRuns?: number; wires?: boolean } = {}) {
  const b = boardFrom(level, level.solution.parts, level.solution.wires);
  return JSON.stringify({
    parts: [...b.parts.filter(p => !p.fixed), ...(o.extra ?? [])],
    wires: o.wires === false ? [] : b.wires,
    uid: 500, failedRuns: o.failedRuns ?? 0,
  });
}
export const L = (id: number) => LEVELS.find(l => l.id === id)!;

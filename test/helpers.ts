import { PartInst, Board, WireInst } from '../src/parts';
import { Circuit, TestRun, Scenario } from '../src/circuit';

let n = 0;
export const part = (type: string, x: number, y: number, o: Partial<PartInst> = {}): PartInst => ({ id: o.id ?? `${type}${++n}`, type, variant: 0, x, y, rot: 0, ...o });
export const wire = (a: string, b: string, o: Partial<WireInst> = {}): WireInst => {
  const [pa, ta] = a.split('.'), [pb, tb] = b.split('.');
  return { id: `w${++n}`, a: { part: pa, term: +ta }, b: { part: pb, term: +tb }, ...o };
};
export const board = (parts: PartInst[], wires: [string, string][] = []): Board => ({ parts, wires: wires.map(([a, b]) => wire(a, b)) });

/** Run a circuit for `seconds` of simulated time. */
export function settle(c: Circuit, seconds: number) { const steps = Math.round(seconds / 0.002); for (let k = 0; k < steps; k++) c.step(); }
export function runScenario(c: Circuit, sc: Scenario) { const tr = new TestRun(c, sc); let g = 0; while (!tr.done && g++ < 1e5) tr.advance(0.1); return tr; }

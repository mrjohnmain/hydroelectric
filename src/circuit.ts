// Turns the pipes-and-parts board into a real circuit, runs it, and records tests.
import { Sim, Elem, makeElem } from './sim';
import { Board, PartInst, PARTS, termWorld } from './parts';

export const SIM_DT = 0.002;
/** Most steps one advance() call will take (a runaway or infinite time never freezes the page). */
const MAX_STEPS = 5000;
export const LAMP_RATED_W = 0.6;
export const LAMP_BLOW_W = 1.0;
export const LED_RATED_A = 0.02;
export const LED_BLOW_A = 0.06;
export const ZENER_BLOW_W = 1.0;

export interface PartRT {
  v: number; i: number;   // volts across / amps through (a -> b; for the pump: amps delivered)
  b: number;              // brightness 0..1.5 (lamps, LEDs)
  blown: boolean;
  arc: boolean;           // a switch opening with a huge voltage spike
  spin: number;           // animation angle, advanced by the renderer
  heat: number;
  arcT: number;
  vg: number;             // gate/base pressure (MOSFET vgs, BJT vbe)
  v2: number; i2: number; // transformer secondary, BJT base current
}

export class Circuit {
  sim: Sim;
  rt = new Map<string, PartRT>();
  wireI = new Map<string, number>();
  nodeOfTerm = new Map<string, number>();
  private main = new Map<string, Elem>();
  private wireEl = new Map<string, Elem>();
  parts: PartInst[];
  vmax = 3;
  time = 0;

  constructor(public board: Board) {
    this.parts = board.parts;
    // --- union terminals that share a grid point or are joined... (wires are real elements, only coincident points merge)
    const keys: string[] = [];
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while (parent.get(r)! !== r) r = parent.get(r)!;
      while (parent.get(k)! !== r) { const n = parent.get(k)!; parent.set(k, r); k = n; }
      return r;
    };
    const union = (a: string, b: string) => parent.set(find(a), find(b));
    const byPos = new Map<string, string>();
    for (const p of board.parts) {
      PARTS[p.type].terms.forEach((_, ti) => {
        const k = `${p.id}:${ti}`;
        keys.push(k); parent.set(k, k);
        const w = termWorld(p, ti), pk = `${w.x},${w.y}`;
        if (byPos.has(pk)) union(k, byPos.get(pk)!); else byPos.set(pk, k);
      });
    }
    // find reference (ground): negative side of the first source
    const src = board.parts.find(p => p.type === 'pump' || p.type === 'acpump');
    const nodeIdx = new Map<string, number>();
    let next = 1;
    if (src) nodeIdx.set(find(`${src.id}:1`), 0);
    for (const k of keys) {
      const r = find(k);
      if (!nodeIdx.has(r)) nodeIdx.set(r, src ? next++ : (nodeIdx.size === 0 ? 0 : next++));
    }
    const n = (id: string, t: number) => nodeIdx.get(find(`${id}:${t}`))!;
    for (const k of keys) this.nodeOfTerm.set(k, nodeIdx.get(find(k))!);

    const elems: Elem[] = [];
    for (const p of board.parts) {
      const a = n(p.id, 0), b = n(p.id, 1);
      const val = PARTS[p.type].variants[p.variant] ?? PARTS[p.type].variants[0];
      let e: Elem;
      switch (p.type) {
        case 'pump': { const E = val.value; e = makeElem('V', a, b, 2, 0, { wave: () => E }); this.vmax = Math.max(this.vmax, E); break; }
        case 'acpump': {
          const E = val.value, f = val.value2 ?? 1;
          e = makeElem('V', a, b, 2, 0, { wave: t => E * Math.sin(2 * Math.PI * f * t) });
          this.vmax = Math.max(this.vmax, E); break;
        }
        case 'resistor': e = makeElem('R', a, b, val.value); break;
        case 'rheostat': e = makeElem('R', a, b, 20 + 480 * (p.dial ?? 0.5)); break;
        case 'capacitor': e = makeElem('C', a, b, val.value); break;
        case 'inductor': e = makeElem('L', a, b, val.value, 1 + 0.04 * val.value); break;
        case 'diode': e = makeElem('D', a, b, 0.04, 1e-9); break;
        case 'led': e = makeElem('D', a, b, 0.08, 1e-12); break;
        case 'zener': e = makeElem('Z', a, b, val.value); break;
        case 'lamp': e = makeElem('R', a, b, 60); break;
        case 'motor': e = makeElem('L', a, b, 20, 30); break;
        case 'switch': case 'button': e = makeElem('R', a, b, 0.02); break;
        case 'voltmeter': e = makeElem('R', a, b, 1e6); break;
        case 'ammeter': e = makeElem('R', a, b, 0.05); break;
        case 'bjt': {
          // terminals: 0 base, 1 collector, 2 emitter
          e = makeElem('Q', n(p.id, 1), n(p.id, 2), val.value, 0, { g: n(p.id, 0) });
          break;
        }
        case 'transformer': {
          const L1 = 100, N = val.value, lw = (L: number) => 1 + 0.04 * L;
          e = makeElem('T', a, b, L1, lw(L1), { g: n(p.id, 2), h: n(p.id, 3), ratio: N, r2: lw(L1 * N * N) });
          break;
        }
        case 'nmos': {
          // terminals: 0 gate, 1 drain, 2 source
          const g = n(p.id, 0), d = n(p.id, 1), s = n(p.id, 2);
          e = makeElem('M', d, s, 0.05, 2, { g });
          elems.push(makeElem('C', g, s, 1e-5)); // gate capacitance: a floating gate remembers its charge
          break;
        }
        default: throw new Error('unknown part ' + p.type);
      }
      elems.push(e);
      this.main.set(p.id, e);
      this.rt.set(p.id, { v: 0, i: 0, b: 0, blown: false, arc: false, spin: 0, heat: 0, arcT: 0, vg: 0, v2: 0, i2: 0 });
    }
    for (const w of board.wires) {
      if (!parent.has(`${w.a.part}:${w.a.term}`) || !parent.has(`${w.b.part}:${w.b.term}`)) { this.wireI.set(w.id, 0); continue; }   // a pipe to a connector that does not exist carries nothing
      const a = n(w.a.part, w.a.term), b = n(w.b.part, w.b.term);
      if (a === b) { this.wireI.set(w.id, 0); continue; }
      const e = makeElem('R', a, b, 0.05);
      elems.push(e);
      this.wireEl.set(w.id, e);
    }
    this.sim = new Sim(next, elems);
  }

  /** Node voltage at a board terminal. */
  termV(part: string, term: number): number {
    const k = this.nodeOfTerm.get(`${part}:${term}`);
    return k === undefined ? 0 : this.sim.nodeV[k];
  }

  step(dt = SIM_DT) {
    // apply the player's taps and dials
    for (const p of this.parts) {
      const e = this.main.get(p.id)!;
      if (p.type === 'switch' || p.type === 'button') e.p = p.on ? 0.02 : 1e9;
      else if (p.type === 'rheostat') e.p = 20 + 480 * (p.dial ?? 0.5);
    }
    this.sim.step(dt);
    this.time += dt;
    for (const p of this.parts) {
      const e = this.main.get(p.id)!, r = this.rt.get(p.id)!;
      r.v = e.v; r.i = e.i;
      if (p.type === 'pump' || p.type === 'acpump') r.i = -e.i;
      if (p.type === 'nmos' || p.type === 'bjt') {
        r.vg = this.termV(p.id, 0) - this.termV(p.id, 2); r.i2 = e.i2;
        const P = Math.abs(e.v * e.i);
        r.heat = P > 1.5 ? r.heat + dt : Math.max(0, r.heat - 2 * dt);
        if (r.heat > 0.2 && !r.blown) { r.blown = true; e.off = true; }
      }
      if (p.type === 'transformer') { r.v2 = e.v2; r.i2 = e.i2; }
      if (p.type === 'lamp') {
        const P = Math.max(0, e.v * e.i);
        r.b += (Math.min(1.6, P / LAMP_RATED_W) - r.b) * (1 - Math.exp(-dt / 0.06));
        r.heat = P > LAMP_BLOW_W ? r.heat + dt : Math.max(0, r.heat - 2 * dt);
        if (r.heat > 0.3 && !r.blown) { r.blown = true; e.p = 1e9; }
      } else if (p.type === 'led') {
        r.b += (Math.min(1.6, Math.max(0, e.i) / LED_RATED_A) - r.b) * (1 - Math.exp(-dt / 0.02));
        r.heat = e.i > LED_BLOW_A ? r.heat + dt : Math.max(0, r.heat - 2 * dt);
        if (r.heat > 0.1 && !r.blown) { r.blown = true; e.off = true; }
      } else if (p.type === 'zener') {
        const P = Math.abs(e.v * e.i);
        r.heat = P > ZENER_BLOW_W ? r.heat + dt : Math.max(0, r.heat - 2 * dt);
        if (r.heat > 0.2 && !r.blown) { r.blown = true; e.off = true; }
      } else if (p.type === 'switch' || p.type === 'button') {
        if (!p.on && Math.abs(e.v) > 40) r.arcT = 0.25;
        r.arcT = Math.max(0, r.arcT - dt);
        r.arc = r.arcT > 0;
      }
    }
    for (const [id, e] of this.wireEl) this.wireI.set(id, e.i);
  }

  advance(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    const n = Math.min(MAX_STEPS, Math.max(1, Math.round(seconds / SIM_DT)));
    for (let k = 0; k < n; k++) this.step(SIM_DT);
  }
}

// ---------------- tests / scenarios ----------------

export interface Phase { at: number; sw?: Record<string, boolean>; dial?: Record<string, number> }
export interface Scenario { duration: number; phases: Phase[] }
export interface Sample { t: number; p: Record<string, { v: number; i: number; b: number; blown: boolean; arc: boolean; vg: number }> }

export class Trace {
  samples: Sample[] = [];
  win(t0: number, t1: number): Sample[] { return this.samples.filter(s => s.t >= t0 && s.t <= t1); }
  vals(id: string, key: 'v' | 'i' | 'b' | 'vg', t0: number, t1 = t0): number[] {
    return this.win(t0, t1 + 1e-9).map(s => s.p[id]?.[key] ?? 0);
  }
  mean(id: string, key: 'v' | 'i' | 'b' | 'vg', t0: number, t1: number, abs = false) {
    const v = this.vals(id, key, t0, t1).map(x => (abs ? Math.abs(x) : x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }
  min(id: string, key: 'v' | 'i' | 'b' | 'vg', t0: number, t1 = t0) { return Math.min(...this.vals(id, key, t0, t1)); }
  max(id: string, key: 'v' | 'i' | 'b' | 'vg', t0: number, t1 = t0) { return Math.max(...this.vals(id, key, t0, t1)); }
  /** True if the value stays within [lo, hi] for the whole time window. */
  within(id: string, key: 'v' | 'i' | 'b' | 'vg', t0: number, t1: number, lo: number, hi: number) {
    const v = this.vals(id, key, t0, t1);
    return v.length > 0 && v.every(x => x >= lo && x <= hi);
  }
  anyBlown(): string[] {
    const last = this.samples[this.samples.length - 1];
    return last ? Object.entries(last.p).filter(([, s]) => s.blown).map(([id]) => id) : [];
  }
}

export class TestRun {
  t = 0;
  done = false;
  trace = new Trace();
  private saved = new Map<string, { on?: boolean; dial?: number }>();
  private nextPhase = 0;
  private sinceSample = 1;

  constructor(public circuit: Circuit, public scenario: Scenario) {
    for (const p of circuit.parts) {
      this.saved.set(p.id, { on: p.on, dial: p.dial });
      if (p.type === 'switch' || p.type === 'button') p.on = false;
      if (p.type === 'rheostat') p.dial = 0.5;
    }
    this.applyPhases();
  }

  private applyPhases() {
    const ph = this.scenario.phases;
    while (this.nextPhase < ph.length && ph[this.nextPhase].at <= this.t + 1e-9) {
      const f = ph[this.nextPhase++];
      for (const p of this.circuit.parts) {
        if (p.type === 'switch' || p.type === 'button') {
          const v = f.sw?.[p.id] ?? (p.fixed ? undefined : f.sw?.['*']);
          if (v !== undefined) p.on = v;
        }
        if (p.type === 'rheostat') {
          const v = f.dial?.[p.id] ?? (p.fixed ? undefined : f.dial?.['*']);
          if (v !== undefined) p.dial = v;
        }
      }
    }
  }

  /** Current phase label index (for UI). */
  get phaseIndex() { return Math.max(0, this.nextPhase - 1); }

  advance(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    const n = Math.min(MAX_STEPS, Math.max(1, Math.round(seconds / SIM_DT)));
    for (let k = 0; k < n && !this.done; k++) {
      this.circuit.step(SIM_DT);
      this.t += SIM_DT;
      this.applyPhases();
      this.sinceSample += SIM_DT;
      if (this.sinceSample >= 0.01 - 1e-9) { this.sinceSample = 0; this.sample(); }
      if (this.t >= this.scenario.duration - 1e-9) { this.done = true; this.restore(); }
    }
  }

  private sample() {
    const p: Sample['p'] = {};
    for (const [id, r] of this.circuit.rt) p[id] = { v: r.v, i: r.i, b: r.b, blown: r.blown, arc: r.arc, vg: r.vg };
    this.trace.samples.push({ t: this.t, p });
  }

  restore() {
    for (const part of this.circuit.parts) {
      const s = this.saved.get(part.id);
      if (s) { part.on = s.on; part.dial = s.dial; }
    }
  }
}

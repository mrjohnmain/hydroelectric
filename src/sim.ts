// A small but genuine circuit simulator: Modified Nodal Analysis, backward-Euler
// time stepping and Newton iteration for the non-linear parts (diodes, zeners,
// MOSFETs). The game's "water" is drawn on top of these real equations.

export type ElemKind = 'R' | 'C' | 'V' | 'L' | 'D' | 'Z' | 'M' | 'Q' | 'T';

export interface Elem {
  kind: ElemKind;
  a: number; // node indices, 0 = ground
  b: number;
  g?: number; // MOSFET gate / BJT base / transformer secondary + node
  h?: number; // transformer secondary - node
  ratio?: number; // transformer turns ratio Ns/Np
  r2?: number; // transformer secondary winding resistance
  p: number; // R: ohms | C: farads | L: henries | V: source resistance | D: n*Vt | Z: breakdown volts | M: k (A/V^2)
  q: number; // L: series resistance | V: unused | D/Z: saturation current | M: threshold volts
  wave?: (t: number) => number; // V: open-circuit voltage over time
  off?: boolean; // element removed (burnt out)
  // results
  v: number; // voltage a -> b
  i: number; // current a -> b through the element
  // internal state
  vPrev: number;
  jPrev: number;
  br: number; // branch row for V and L
  vj1: number;
  vj2: number;
  vgs: number;
  vds: number;
  br2: number;
  jPrev2: number;
  i2: number; // BJT base current / transformer secondary current
  v2: number; // transformer secondary voltage
}

export function makeElem(kind: ElemKind, a: number, b: number, p: number, q = 0, extra: Partial<Elem> = {}): Elem {
  return { kind, a, b, p, q, v: 0, i: 0, vPrev: 0, jPrev: 0, br: -1, vj1: 0, vj2: 0, vgs: 0, vds: 0, br2: -1, jPrev2: 0, i2: 0, v2: 0, ...extra };
}

const GMIN = 1e-9;
/** Smallest resistance / capacitance / inductance the solver will use. A zero or negative value (a bad config or save) would divide by zero. */
const MIN_VALUE = 1e-9;
const pos = (x: number) => (x > MIN_VALUE ? x : MIN_VALUE);
const NVT_Z_REV = 0.03;
const ZENER_IS = 1e-4; // sets how sharply the relief valve pops open

function pnjlim(vnew: number, vold: number, vt: number, vcrit: number): number {
  if (vnew > vcrit && Math.abs(vnew - vold) > 2 * vt) {
    if (vold > 0) {
      const arg = 1 + (vnew - vold) / vt;
      return arg > 0 ? vold + vt * Math.log(arg) : vcrit;
    }
    return vt * Math.log(vnew / vt);
  }
  return vnew;
}

export class Sim {
  t = 0;
  readonly nNodes: number;
  elems: Elem[];
  nodeV: Float64Array;
  private nBranch = 0;
  private size = 0;
  private x: Float64Array;
  private xn: Float64Array;
  private A: Float64Array;
  private rhs: Float64Array;
  private limited = false;

  constructor(nNodes: number, elems: Elem[]) {
    this.nNodes = nNodes;
    this.elems = elems;
    for (const e of elems) {
      if (e.kind === 'V' || e.kind === 'L') e.br = this.nBranch++;
      if (e.kind === 'T') { e.br = this.nBranch++; e.br2 = this.nBranch++; }
    }
    this.size = nNodes - 1 + this.nBranch;
    this.x = new Float64Array(this.size);
    this.xn = new Float64Array(this.size);
    this.A = new Float64Array(this.size * this.size);
    this.rhs = new Float64Array(this.size);
    this.nodeV = new Float64Array(nNodes);
  }

  private idx(n: number) { return n - 1; } // -1 means ground

  private add(r: number, c: number, v: number) {
    if (r < 0 || c < 0) return;
    this.A[r * this.size + c] += v;
  }
  private addRhs(r: number, v: number) { if (r >= 0) this.rhs[r] += v; }
  private cond(a: number, b: number, g: number) {
    const ia = this.idx(a), ib = this.idx(b);
    this.add(ia, ia, g); this.add(ib, ib, g); this.add(ia, ib, -g); this.add(ib, ia, -g);
  }
  /** current source: I flows a -> b through the source */
  private isrc(a: number, b: number, I: number) {
    this.addRhs(this.idx(a), -I); this.addRhs(this.idx(b), I);
  }
  private volt(n: number) { return n === 0 ? 0 : this.x[n - 1]; }

  private junction(na: number, nk: number, off: number, is: number, nvt: number, which: 1 | 2, e: Elem, sub = 1) {
    const vdRaw = this.volt(na) - this.volt(nk);
    const vjRaw = vdRaw - off;
    const vold = which === 1 ? e.vj1 : e.vj2;
    const vcrit = nvt * Math.log(nvt / (Math.SQRT2 * is));
    const vj = pnjlim(vjRaw, vold, nvt, vcrit);
    if (vj !== vjRaw) this.limited = true;
    if (which === 1) e.vj1 = vj; else e.vj2 = vj;
    const ex = Math.exp(Math.min(vj / nvt, 60));
    const i0 = is * (ex - sub);
    const g = (is * ex) / nvt + GMIN;
    this.cond(na, nk, g);
    this.isrc(na, nk, i0 - g * (vj + off));
  }

  private mosParams(e: Elem, vgs: number, vds: number) {
    const k = e.p, vth = e.q, lam = 0.02;
    const vov = vgs - vth;
    if (vov <= 0) return { id: 0, gm: 0, gds: 0 };
    const cl = 1 + lam * vds;
    if (vds < vov) {
      const core = k * (2 * vov * vds - vds * vds);
      return { id: core * cl, gm: 2 * k * vds * cl, gds: 2 * k * (vov - vds) * cl + core * lam };
    }
    const core = k * vov * vov;
    return { id: core * cl, gm: 2 * k * vov * cl, gds: core * lam };
  }

  private stampAll(dt: number) {
    this.A.fill(0);
    this.rhs.fill(0);
    const nn = this.nNodes - 1;
    for (let n = 1; n < this.nNodes; n++) this.add(n - 1, n - 1, GMIN);
    for (const e of this.elems) {
      switch (e.kind) {
        case 'R':
          this.cond(e.a, e.b, 1 / pos(e.p));
          break;
        case 'C': {
          const G = pos(e.p) / dt;
          this.cond(e.a, e.b, G);
          this.isrc(e.a, e.b, -G * e.vPrev);
          break;
        }
        case 'V':
        case 'L': {
          const rb = nn + e.br, ia = this.idx(e.a), ib = this.idx(e.b);
          this.add(ia, rb, 1); this.add(ib, rb, -1);
          this.add(rb, ia, 1); this.add(rb, ib, -1);
          let Z: number, E: number;
          if (e.kind === 'V') { Z = e.p; E = e.wave ? e.wave(this.t) : 0; }
          else { const L = pos(e.p); Z = e.q + L / dt; E = -(L / dt) * e.jPrev; }
          this.add(rb, rb, -Z);
          this.rhs[rb] += E;
          break;
        }
        case 'D':
          if (e.off) { this.cond(e.a, e.b, GMIN); break; }
          this.junction(e.a, e.b, 0, e.q, e.p, 1, e);
          break;
        case 'Z':
          if (e.off) { this.cond(e.a, e.b, GMIN); break; }
          this.junction(e.a, e.b, 0, 1e-9, 0.04, 1, e);
          this.junction(e.b, e.a, e.p, ZENER_IS, NVT_Z_REV, 2, e, 0);
          break;
        case 'M': {
          if (e.off) { this.cond(e.a, e.b, GMIN); break; }
          const g = e.g!;
          const d = e.a, s = e.b;
          let vgs = this.volt(g) - this.volt(s);
          let vds = this.volt(d) - this.volt(s);
          const lim = (nv: number, ov: number) => {
            const c = Math.max(-1.5, Math.min(1.5, nv - ov));
            if (c !== nv - ov) this.limited = true;
            return ov + c;
          };
          vgs = lim(vgs, e.vgs); vds = lim(vds, e.vds);
          e.vgs = vgs; e.vds = vds;
          const { id, gm, gds } = this.mosParams(e, vgs, vds);
          const ig = this.idx(g), id_ = this.idx(d), is_ = this.idx(s);
          this.cond(d, s, gds + GMIN);
          this.add(id_, ig, gm); this.add(id_, is_, -gm);
          this.add(is_, ig, -gm); this.add(is_, is_, gm);
          this.isrc(d, s, id - gm * vgs - gds * vds);
          break;
        }
        case 'Q': {
          // NPN bipolar transistor, Ebers-Moll. a = collector, b = emitter, g = base.
          if (e.off) { this.cond(e.a, e.b, GMIN); break; }
          const C = e.a, E = e.b, B = e.g!, Vt = 0.026, Is = 1e-14, bf = pos(e.p), br = 2;
          const vcrit = Vt * Math.log(Vt / (Math.SQRT2 * Is));
          const vbe = pnjlim(this.volt(B) - this.volt(E), e.vj1, Vt, vcrit);
          const vbc = pnjlim(this.volt(B) - this.volt(C), e.vj2, Vt, vcrit);
          if (vbe !== this.volt(B) - this.volt(E) || vbc !== this.volt(B) - this.volt(C)) this.limited = true;
          e.vj1 = vbe; e.vj2 = vbc;
          const efe = Math.exp(Math.min(vbe / Vt, 60)), efc = Math.exp(Math.min(vbc / Vt, 60));
          const If = Is * (efe - 1), Ir = Is * (efc - 1), gif = (Is * efe) / Vt + GMIN, gir = (Is * efc) / Vt + GMIN;
          const Ic = If - Ir * (1 + 1 / br), Ib = If / bf + Ir / br;
          const cBE = gif, cBC = -gir * (1 + 1 / br);
          const bBE = gif / bf, bBC = gir / br;
          const rows: [number, number, number, number][] = [[C, Ic, cBE, cBC], [B, Ib, bBE, bBC], [E, -(Ic + Ib), -(cBE + bBE), -(cBC + bBC)]];
          for (const [n, I0, dBE, dBC] of rows) {
            const r = this.idx(n);
            this.add(r, this.idx(B), dBE + dBC); this.add(r, this.idx(E), -dBE); this.add(r, this.idx(C), -dBC);
            this.addRhs(r, -(I0 - dBE * vbe - dBC * vbc));
          }
          break;
        }
        case 'T': {
          // transformer: two magnetically coupled windings (primary a-b, secondary g-h)
          const L1 = e.p, R1 = e.q, N = e.ratio!, L2 = N * N * L1, M = 0.99 * N * L1, R2 = e.r2!;
          const r1 = nn + e.br, r2 = nn + e.br2;
          const ia = this.idx(e.a), ib = this.idx(e.b), ig = this.idx(e.g!), ih = this.idx(e.h!);
          this.add(ia, r1, 1); this.add(ib, r1, -1); this.add(ig, r2, 1); this.add(ih, r2, -1);
          this.add(r1, ia, 1); this.add(r1, ib, -1); this.add(r1, r1, -(R1 + L1 / dt)); this.add(r1, r2, -M / dt);
          this.add(r2, ig, 1); this.add(r2, ih, -1); this.add(r2, r2, -(R2 + L2 / dt)); this.add(r2, r1, -M / dt);
          this.rhs[r1] += -(L1 / dt) * e.jPrev - (M / dt) * e.jPrev2;
          this.rhs[r2] += -(M / dt) * e.jPrev - (L2 / dt) * e.jPrev2;
          break;
        }
      }
    }
  }

  private solve(): boolean {
    const n = this.size, A = this.A, b = this.rhs;
    for (let c = 0; c < n; c++) {
      let piv = c, best = Math.abs(A[c * n + c]);
      for (let r = c + 1; r < n; r++) {
        const v = Math.abs(A[r * n + c]);
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-18) return false;
      if (piv !== c) {
        for (let k = c; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; }
        const t = b[c]; b[c] = b[piv]; b[piv] = t;
      }
      const d = A[c * n + c];
      for (let r = c + 1; r < n; r++) {
        const f = A[r * n + c] / d;
        if (f === 0) continue;
        for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
        b[r] -= f * b[c];
      }
    }
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= A[r * n + k] * this.xn[k];
      this.xn[r] = s / A[r * n + r];
    }
    return true;
  }

  step(dt: number) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;   // a zero, negative or NaN time step would divide by zero in every C and L
    this.t += dt;
    const n = this.size;
    for (let it = 0; it < 60; it++) {
      this.limited = false;
      this.stampAll(dt);
      if (!this.solve()) { this.x.fill(0); break; }
      let conv = !this.limited;
      for (let k = 0; k < n; k++) {
        const nv = this.xn[k];
        if (!Number.isFinite(nv)) { this.xn.fill(0); conv = false; break; }
        if (Math.abs(nv - this.x[k]) > 1e-6 + 1e-4 * Math.abs(nv)) conv = false;
      }
      this.x.set(this.xn);
      if (conv) break;
    }
    this.commit(dt);
  }

  private commit(dt: number) {
    const nn = this.nNodes - 1;
    for (let k = 1; k < this.nNodes; k++) this.nodeV[k] = this.x[k - 1];
    for (const e of this.elems) {
      const va = this.volt(e.a), vb = this.volt(e.b);
      e.v = va - vb;
      switch (e.kind) {
        case 'R': e.i = e.v / pos(e.p); break;
        case 'C': e.i = (pos(e.p) / dt) * (e.v - e.vPrev); e.vPrev = e.v; break;
        case 'V': e.i = this.x[nn + e.br]; break;
        case 'L': e.i = this.x[nn + e.br]; e.jPrev = e.i; break;
        case 'D':
          e.i = e.off ? 0 : e.q * (Math.exp(Math.min(e.v / e.p, 60)) - 1);
          break;
        case 'Z':
          e.i = e.off ? 0 : 1e-9 * (Math.exp(Math.min(e.v / 0.04, 60)) - 1) -
            ZENER_IS * Math.exp(Math.min((-e.v - e.p) / NVT_Z_REV, 60));
          break;
        case 'Q': {
          const Vt = 0.026, Is = 1e-14, vb = this.volt(e.g!), vbb = this.volt(e.b);
          const If = Is * (Math.exp(Math.min((vb - vbb) / Vt, 60)) - 1);
          const Ir = Is * (Math.exp(Math.min((vb - va) / Vt, 60)) - 1);
          e.i = e.off ? 0 : If - Ir * 1.5;
          e.i2 = e.off ? 0 : If / pos(e.p) + Ir / 2;
          break;
        }
        case 'T':
          e.i = this.x[nn + e.br]; e.jPrev = e.i;
          e.i2 = this.x[nn + e.br2]; e.jPrev2 = e.i2;
          e.v2 = this.volt(e.g!) - this.volt(e.h!);
          break;
        case 'M': {
          e.i = e.off ? 0 : this.mosParams(e, this.volt(e.g!) - vb, va - vb).id;
          break;
        }
      }
    }
  }
}

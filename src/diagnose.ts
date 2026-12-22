import { Board, PARTS, termWorld } from './parts';
import { Circuit, TestRun } from './circuit';

export interface Diagnosis {
  messages: string[];
  /** "partId:termIndex" of connectors that have no pipe */
  open: Set<string>;
}

/** Plain-language reasons why a circuit might not be working - used after a failed test. */
export function diagnose(board: Board): Diagnosis {
  const messages: string[] = [];
  const open = new Set<string>();
  const name = (id: string) => PARTS[board.parts.find(p => p.id === id)!.type].name;

  // --- connectivity: pipes, plus connectors sharing a grid point
  const parent = new Map<string, string>();
  const find = (k: string): string => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const byPos = new Map<string, string>();
  const joined = new Set<string>();
  for (const p of board.parts) PARTS[p.type].terms.forEach((_, ti) => {
    const k = `${p.id}:${ti}`; parent.set(k, k);
    const w = termWorld(p, ti), pk = `${w.x},${w.y}`;
    if (byPos.has(pk)) { union(k, byPos.get(pk)!); joined.add(k); joined.add(byPos.get(pk)!); } else byPos.set(pk, k);
  });
  for (const w of board.wires) { const a = `${w.a.part}:${w.a.term}`, b = `${w.b.part}:${w.b.term}`; union(a, b); joined.add(a); joined.add(b); }

  // --- 1. connectors with no pipe
  const perPart = new Map<string, number>();
  for (const p of board.parts) PARTS[p.type].terms.forEach((_, ti) => {
    const k = `${p.id}:${ti}`;
    if (!joined.has(k)) { open.add(k); perPart.set(p.id, (perPart.get(p.id) ?? 0) + 1); }
  });
  for (const [id, n] of perPart) {
    const total = PARTS[board.parts.find(p => p.id === id)!.type].terms.length;
    messages.push(`🔌 The ${name(id)} has ${n === total ? 'no pipes at all' : n === 1 ? 'a connector with no pipe' : n + ' connectors with no pipe'}. Water can only flow round a complete loop – look for the pulsing orange rings and join them up.`);
  }

  // --- 2. a pump whose two ends are joined by pipe only
  for (const p of board.parts) if (p.type === 'pump' || p.type === 'acpump') {
    if (find(`${p.id}:0`) === find(`${p.id}:1`)) messages.push(`⚡ The pump's + and − connectors are joined straight together, with nothing in between. The water just goes round and round the pump and never passes through your parts.`);
  }

  // --- 3. one-way parts fitted backwards (checked in a quick run with every tap open)
  try {
    const c = new Circuit(board);
    const tr = new TestRun(c, { duration: 0.6, phases: [{ at: 0, sw: { '*': true } }] } as any);
    while (!tr.done) tr.advance(0.1);
    for (const p of board.parts) {
      if (p.type !== 'diode' && p.type !== 'led') continue;
      const rt = c.rt.get(p.id);
      if (rt && rt.v < -0.3 && Math.abs(rt.i) < 1e-6) messages.push(`↩️ The ${name(p.id)} is in backwards. Water only flows through it one way – the way its arrow points (in at the anode, out at the cathode). Press its ⟳ button to turn it round.`);
    }
    tr.restore();
  } catch { /* diagnosis is best-effort */ }

  return { messages, open };
}

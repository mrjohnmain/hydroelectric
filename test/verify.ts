import { LEVELS, boardFrom, Level } from '../src/levels';
import { Circuit, TestRun } from '../src/circuit';
import { PartInst, partBounds, partFits } from '../src/parts';

function run(level: Level, parts: PartInst[], wires: [string, string][]) {
  const c = new Circuit(boardFrom(level, parts, wires));
  const tr = new TestRun(c, level.scenario);
  while (!tr.done) tr.advance(0.1);
  const results = level.objectives.map(o => ({ text: o.text, ok: o.test(tr.trace) }));
  const blown = tr.trace.anyBlown();
  return { results, blown, pass: results.every(r => r.ok) && blown.length === 0 };
}

let bad = 0;
function overlaps(a: PartInst, b: PartInst) {
  const x = partBounds(a), y = partBounds(b);
  return x.x1 > y.x0 && x.x0 < y.x1 && x.y1 > y.y0 && x.y0 < y.y1;
}
for (const l of LEVELS) {
  const all = [...l.fixed, ...l.solution.parts];
  all.forEach((p, i) => {
    if (!partFits(p)) { console.log(`LAYOUT L${l.id}: ${p.id} off board`); bad++; }
    for (let j = i + 1; j < all.length; j++) if (overlaps(p, all[j])) { console.log(`LAYOUT L${l.id}: ${p.id} overlaps ${all[j].id}`); bad++; }
  });
}
for (const l of LEVELS) {
  const s = run(l, l.solution.parts, l.solution.wires);
  console.log(`${s.pass ? 'PASS' : 'FAIL'}  L${l.id} ${l.title}${s.blown.length ? '  blown: ' + s.blown : ''}`);
  if (!s.pass) { bad++; s.results.filter(r => !r.ok).forEach(r => console.log('      x ' + r.text)); }
  for (const d of l.decoys ?? []) {
    const r = run(l, d.parts, d.wires);
    console.log(`   decoy ${r.pass ? 'WRONGLY PASSES' : 'fails ok'}: ${d.why}`);
    if (r.pass) bad++;
  }
  // parts without polarity must work whichever way round they are wired
  const NONPOLAR = ['resistor', 'rheostat', 'capacitor', 'inductor', 'switch', 'button', 'lamp'];
  const swapped = (ids: Set<string>) => l.solution.wires.map(([a, b]) => [a, b].map(e => { const [id, t] = e.split('.'); return ids.has(id) ? `${id}.${1 - +t}` : e; }) as [string, string]);
  const np = new Set([...l.fixed, ...l.solution.parts].filter(p => NONPOLAR.includes(p.type)).map(p => p.id));
  if (np.size) {
    const r = run(l, l.solution.parts, swapped(np));
    if (!r.pass) { console.log('   REVERSED non-polar parts fail!'); bad++; }
  }
  // empty attempt must fail
  const e = run(l, [], []);
  if (e.pass) { console.log('   EMPTY board passes!'); bad++; }
}
console.log(bad ? `\n${bad} problem(s)` : '\nAll levels verified.');
process.exit(bad ? 1 : 0);

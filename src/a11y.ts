// Keyboard and screen-reader controls for the board. Everything you can do with the mouse
// (add, move, turn, remove, connect, flip switches) is available here as ordinary buttons and menus.
import type { Game } from './game';
import { PARTS, PART_ORDER, PartInst, WireInst, fmtSI } from './parts';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const DIRS: [string, string, number, number][] = [['←', 'left', -1, 0], ['↑', 'up', 0, -1], ['↓', 'down', 0, 1], ['→', 'right', 1, 0]];

export interface A11y { refresh(): void; say(msg: string): void; name(p: PartInst): string }

export function mountA11y(game: Game, root: HTMLElement): A11y {
  root.innerHTML = `<summary>⌨️ Keyboard &amp; screen-reader controls</summary><div class="a11y-body"></div><div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>`;
  const body = root.querySelector('.a11y-body') as HTMLElement, live = root.querySelector('[role=status]') as HTMLElement;
  let msg = 0;
  const say = (m: string) => { live.textContent = ''; const n = ++msg; setTimeout(() => { if (n === msg) live.textContent = m; }, 30); };

  const name = (p: PartInst) => {
    const same = game.board.parts.filter(q => q.type === p.type);
    return PARTS[p.type].name + (same.length > 1 ? ' ' + (same.indexOf(p) + 1) : '');
  };
  const where = (p: PartInst) => `column ${p.x + 1}, row ${p.y + 1}, turned ${p.rot * 90}°`;
  const termName = (part: string, term: number) => {
    const p = game.board.parts.find(q => q.id === part)!;
    return `${name(p)} ${PARTS[p.type].terms[term].label}`;
  };
  const terminals = () => game.board.parts.flatMap(p => PARTS[p.type].terms.map((_, i) => ({ v: `${p.id}:${i}`, t: termName(p.id, i) })));
  const wireName = (w: WireInst) => `${termName(w.a.part, w.a.term)} to ${termName(w.b.part, w.b.term)}`;

  function status(p: PartInst): string {
    const rt = game.circuit.rt.get(p.id);
    if (!rt) return '';
    let s = `Pressure across ${fmtSI(rt.v, 'V')}, flow ${fmtSI(rt.i, 'A')}.`;
    if (p.type === 'lamp' || p.type === 'led') s += ` Brightness ${Math.round(rt.b * 100)}%.`;
    if (rt.blown) s += ' Burnt out.';
    return s;
  }

  function optionsToAdd() {
    const lv = game.level, out: { type: string; variant: number; label: string; rem: number }[] = [];
    if (lv.sandbox) for (const t of PART_ORDER) PARTS[t].variants.forEach((v, k) => out.push({ type: t, variant: k, label: `${PARTS[t].name} (${v.label})`, rem: Infinity }));
    else for (const i of lv.inventory) out.push({ type: i.type, variant: i.variant, label: `${PARTS[i.type].name} (${PARTS[i.type].variants[i.variant].label})`, rem: game.remaining(i.type, i.variant) });
    return out;
  }

  function render() {
    if (!game.circuit) return;
    const focus = (document.activeElement as HTMLElement | null)?.dataset?.k;
    const keep = (id: string) => (body.querySelector('#' + id) as HTMLSelectElement | null)?.value;
    const prevFrom = keep('a11y-from'), prevTo = keep('a11y-to'), prevAdd = keep('a11y-add');
    const locked = !!game.test;
    const add = optionsToAdd().filter(o => o.rem > 0);
    const terms = terminals();
    let h = `<p class="a11y-help">On the board itself: <kbd>[</kbd> and <kbd>]</kbd> choose the previous or next part or pipe, arrow keys move the chosen part, <kbd>R</kbd> turns it, <kbd>Delete</kbd> removes it, <kbd>Space</kbd> flips a switch. Or use the lists below.</p>`;
    if (locked) h += '<p role="note"><b>A test is running.</b> Stop it to change the board.</p>';
    h += `<h3>Add a part</h3><div class="a11y-row"><label for="a11y-add">Part</label><select id="a11y-add" data-k="addsel">${add.map((o, i) => `<option value="${i}">${esc(o.label)}${o.rem !== Infinity ? ` – ${o.rem} left` : ''}</option>`).join('') || '<option value="">None left</option>'}</select><button type="button" data-k="addbtn" data-a="add"${add.length && !locked ? '' : ' disabled'}>Add to board</button></div>`;
    h += `<h3>Parts on the board (${game.board.parts.length})</h3><ul class="a11y-list">`;
    for (const p of game.board.parts) {
      const sel = game.selection?.kind === 'part' && game.selection.id === p.id;
      const dis = locked ? ' disabled' : '';
      h += `<li${sel ? ' aria-current="true"' : ''}><div><b>${esc(name(p))}</b> (${esc(PARTS[p.type].elec)}) – ${esc(PARTS[p.type].variants[p.variant].label)}, ${where(p)}${p.fixed ? ', fixed' : ''}${p.on !== undefined ? `, ${p.on ? 'on' : 'off'}` : ''}. ${esc(status(p))}</div>
      <div class="a11y-acts" data-p="${p.id}"><button type="button" data-k="s${p.id}" data-a="select">${sel ? 'Selected' : 'Select'}</button>`;
      h += `<button type="button" data-k="r${p.id}" data-a="rot"${dis}>Turn</button>`;
      for (const [sym, word] of DIRS) h += `<button type="button" data-k="m${word}${p.id}" data-a="move" data-d="${word}" aria-label="Move ${word}"${dis}>${sym}</button>`;
      if (p.on !== undefined) h += `<button type="button" data-k="t${p.id}" data-a="toggle"${dis}>${p.on ? 'Turn off' : 'Turn on'}</button>`;
      if (p.type === 'rheostat') h += `<label>Setting <input type="range" min="0" max="100" value="${Math.round((p.dial ?? 0.5) * 100)}" data-k="d${p.id}" data-a="dial"></label>`;
      if (!p.fixed) h += `<button type="button" data-k="x${p.id}" data-a="del"${dis}>Remove</button>`;
      h += '</div></li>';
    }
    h += '</ul>';
    const opt = (v: string | undefined) => terms.map(t => `<option value="${t.v}"${t.v === v ? ' selected' : ''}>${esc(t.t)}</option>`).join('');
    h += `<h3>Connect with a pipe</h3><div class="a11y-row"><label for="a11y-from">From</label><select id="a11y-from" data-k="from">${opt(prevFrom)}</select><label for="a11y-to">To</label><select id="a11y-to" data-k="to">${opt(prevTo ?? terms[1]?.v)}</select><button type="button" data-k="conn" data-a="connect"${terms.length > 1 && !locked ? '' : ' disabled'}>Connect</button></div>`;
    h += `<h3>Pipes (${game.board.wires.length})</h3><ul class="a11y-list">`;
    for (const w of game.board.wires) {
      const sel = game.selection?.kind === 'wire' && game.selection.id === w.id;
      h += `<li${sel ? ' aria-current="true"' : ''}><div>${esc(wireName(w))}. Pressure ${game.circuit.termV(w.a.part, w.a.term).toFixed(2)} V, flow ${esc(fmtSI(game.circuit.wireI.get(w.id) ?? 0, 'A'))}.</div>
      <div class="a11y-acts" data-w="${w.id}"><button type="button" data-k="ws${w.id}" data-a="wselect">${sel ? 'Selected' : 'Select'}</button>${w.fixed ? '' : `<button type="button" data-k="wx${w.id}" data-a="wdel"${locked ? ' disabled' : ''}>Remove</button>`}</div></li>`;
    }
    h += '</ul>';
    body.innerHTML = h;
    const addSel = body.querySelector('#a11y-add') as HTMLSelectElement;
    if (prevAdd && addSel.querySelector(`option[value="${prevAdd}"]`)) addSel.value = prevAdd;
    if (focus) (body.querySelector(`[data-k="${CSS.escape(focus)}"]`) as HTMLElement | null)?.focus();
  }

  body.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest('button[data-a]') as HTMLButtonElement | null;
    if (!b) return;
    const part = game.board.parts.find(p => p.id === b.closest<HTMLElement>('[data-p]')?.dataset.p);
    const wire = game.board.wires.find(w => w.id === b.closest<HTMLElement>('[data-w]')?.dataset.w);
    switch (b.dataset.a) {
      case 'add': {
        const o = optionsToAdd().filter(x => x.rem > 0)[+(body.querySelector('#a11y-add') as HTMLSelectElement).value];
        if (!o) break;
        say(game.autoPlace(o.type, o.variant) ? `Added ${o.label}. ${name(game.selectedPart()!)} is at ${where(game.selectedPart()!)}.` : 'There is no free space for that part. Remove something first.');
        break;
      }
      case 'select': game.select({ kind: 'part', id: part!.id }); say(`${name(part!)} selected.`); return;
      case 'rot': game.select({ kind: 'part', id: part!.id }); game.rotateSelection(); say(`${name(part!)} turned. Now ${where(part!)}.`); break;
      case 'move': {
        const [, , dx, dy] = DIRS.find(d => d[1] === b.dataset.d)!;
        say(game.movePart(part!.id, dx, dy) ? `${name(part!)} moved ${b.dataset.d}. Now ${where(part!)}.` : `${name(part!)} cannot move ${b.dataset.d}: something is in the way or it is at the edge.`);
        game.select({ kind: 'part', id: part!.id });
        break;
      }
      case 'toggle': game.toggle(part!); say(`${name(part!)} is now ${part!.on ? 'on' : 'off'}.`); break;
      case 'del': { const n = name(part!); game.select({ kind: 'part', id: part!.id }); game.deleteSelection(); say(`${n} removed, with its pipes.`); break; }
      case 'connect': {
        const f = (body.querySelector('#a11y-from') as HTMLSelectElement).value.split(':'), t = (body.querySelector('#a11y-to') as HTMLSelectElement).value.split(':');
        const from = { part: f[0], term: +f[1] }, to = { part: t[0], term: +t[1] };
        const w = game.connect(from, to);
        say(w ? `Pipe laid from ${wireName(w)}.` : from.part === to.part && from.term === to.term ? 'Choose two different connectors.' : 'Those two connectors are already joined.');
        break;
      }
      case 'wselect': game.select({ kind: 'wire', id: wire!.id }); say(`Pipe ${wireName(wire!)} selected.`); return;
      case 'wdel': { const n = wireName(wire!); game.removeWire(wire!.id); say(`Pipe ${n} removed.`); break; }
    }
    render();
  });
  body.addEventListener('input', e => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.a !== 'dial') return;
    const id = el.closest<HTMLElement>('[data-p]')!.dataset.p!;
    game.setDial(id, +el.value / 100);
    say(`Setting ${el.value} percent.`);
  });

  return { refresh: render, say, name };
}

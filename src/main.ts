import './style.css';
import { LEVELS, SANDBOX, EDITOR, Level, boardFrom } from './levels';
import { Game, TestResult } from './game';
import { PARTS, PART_ORDER, fmtSI } from './parts';
import { PART_DOCS, LESSONS } from './docs';
import { renderIcon } from './render';
import { CustomSpec, DURATIONS, loadCustom, saveCustom, recordChecks, specToLevel, selfTest, encodeSpec, decodeSpec, watchKey, partRole, MARKS } from './custom';
import { store } from './store';
import { mountA11y } from './a11y';
import { Account } from './account';
import { mountAccountUi } from './accountUi';
import { Community, levelKey } from './community';
import { mountCommunityUi } from './communityUi';

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;

// ------------------------------------------------------------------ progress
interface Progress { stars: Record<number, number>; seen: number[]; unlockAll: boolean }
/** Read the saved progress, keeping only well-formed numbers (a damaged or hand-edited save must not break the level map). */
const parseProgress = (raw: string | null): Progress => {
  const out: Progress = { stars: {}, seen: [], unlockAll: false };
  try {
    const p = JSON.parse(raw ?? '{}');
    if (typeof p !== 'object' || p === null) return out;
    if (typeof p.stars === 'object' && p.stars !== null && !Array.isArray(p.stars)) for (const [k, v] of Object.entries(p.stars)) if (Number.isFinite(+k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) out.stars[+k] = Math.min(3, v);
    if (Array.isArray(p.seen)) out.seen = p.seen.filter((x: unknown): x is number => typeof x === 'number' && Number.isFinite(x));
    out.unlockAll = p.unlockAll === true;
  } catch { /* damaged save: start fresh */ }
  return out;
};
const loadProg = (): Progress => parseProgress(store.get('hydro.progress'));
let prog = loadProg();
const saveProg = () => { try { store.set('hydro.progress', JSON.stringify({ stars: prog.stars, seen: prog.seen, unlockAll: false })); } catch { /* ignore */ } };
const unlocked = (l: Level) => prog.unlockAll || l.id === 1 || (prog.stars[l.id - 1] ?? 0) > 0 || (prog.stars[l.id] ?? 0) > 0;

// ------------------------------------------------------------------ screens
type ScreenName = 'menu' | 'levels' | 'game' | 'codex' | 'community';
let current: ScreenName = 'menu', previous: ScreenName = 'menu';
function go(name: ScreenName) {
  if (name !== current) previous = current;
  current = name;
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('show'));
  $('#screen-' + name).classList.add('show');
  if (name === 'game') game.start(); else game.stop();
  if (name === 'levels') renderLevels();
  if (name === 'community') void communityUi.show();
  document.querySelectorAll('#appbar nav button').forEach(b => b.classList.remove('on'));
  if (name === 'levels') $('#nav-levels').classList.add('on');
  if (name === 'codex') $('#nav-guide').classList.add('on');
  if (name === 'game' && game.level === EDITOR) $('#nav-create').classList.add('on');
  window.scrollTo(0, 0);
}

let modalReturn: HTMLElement | null = null;
function modal(html: string, actions: { label: string; cls?: string; fn?: () => void; keep?: boolean }[]) {
  const root = $('#modal-root');
  if (!root.firstElementChild) modalReturn = document.activeElement as HTMLElement | null;
  root.innerHTML = `<div class="modal card" role="dialog" aria-modal="true" aria-labelledby="modal-h">${html}<div class="actions"></div></div>`;
  const box = root.querySelector('.actions')!;
  root.querySelector('h2')?.setAttribute('id', 'modal-h');
  for (const a of actions) {
    const b = document.createElement('button'); b.className = 'btn ' + (a.cls ?? ''); b.textContent = a.label;
    b.onclick = () => { if (!a.keep) closeModal(); a.fn?.(); }; box.appendChild(b);
  }
  ((box.querySelector('.go') ?? box.querySelector('button')) as HTMLElement | null)?.focus();
}
const closeModal = () => { $('#modal-root').innerHTML = ''; modalReturn?.focus?.(); modalReturn = null; };
// Escape closes the dialog; Tab stays inside it while it is open.
document.addEventListener('keydown', e => {
  const m = document.querySelector<HTMLElement>('#modal-root .modal[aria-modal]');
  if (!m) return;
  if (e.key === 'Escape') { if (!m.querySelector('#acct-title')) { e.stopPropagation(); closeModal(); } return; }   // the account dialog closes itself
  if (e.key !== 'Tab') return;
  const f = [...m.querySelectorAll<HTMLElement>('button, a[href], select, input, textarea, [tabindex]:not([tabindex="-1"])')];
  if (!f.length) return;
  const i = f.indexOf(document.activeElement as HTMLElement), last = f.length - 1;
  if (e.shiftKey && i <= 0) { e.preventDefault(); f[last].focus(); }
  else if (!e.shiftKey && (i === last || i < 0)) { e.preventDefault(); f[0].focus(); }
}, true);
const stars = (n: number, cls = 'stars') => `<div class="${cls}">${[1, 2, 3].map(i => `<span class="${i <= n ? '' : 'off'}">★</span>`).join('')}</div>`;
const svg = (inner: string) => `<svg viewBox="0 0 90 40">${inner}</svg>`;
const esc = (s: unknown) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// ------------------------------------------------------------------ menu
function renderMenu() {
  $('#screen-menu').innerHTML = `
    <div class="logo"><svg class="mark xl" viewBox="-14 -4 68 62" aria-hidden="true" focusable="false"><path d="M20 3C20 3 4 22 4 34a16 16 0 0 0 32 0C36 22 20 3 20 3z" fill="#7ee8fa" stroke="#1b2a4e" stroke-width="3" stroke-linejoin="round"/><path transform="translate(20 32) rotate(30) scale(2.1) translate(-20.5 -32.5)" d="M22 19 13 34h6l-2 12 11-16h-6z" fill="#ffd32a" stroke="#1b2a4e" stroke-width="1.2" stroke-linejoin="round"/></svg><span><span class="drop">Hydro</span>-Electric</span></div>
    <div class="tag">Build real circuits from plumbing supplies!</div>
    <div class="menu-btns">
      <button class="btn big" id="m-play">▶ Play</button>
      <button class="btn alt" id="m-create">🛠️ Create your own challenge</button>
      <button class="btn" id="m-sandbox">🧪 Sandbox (free play)</button>
    </div>
    <div class="card howto"><h3>How to play</h3><ol>
      <li><b>Drag parts</b> from the tray onto the board, or just tap them.</li>
      <li><b>Drag from one round connector to another</b> to lay a pipe between them.</li>
      <li>Tap <b>taps</b> to open and close them. Hold <b>buttons</b> down. Use the <b>⟳</b> and <b>✕</b> buttons above a part to rotate or remove it.</li>
      <li>Touch or hover over anything to see its <b>pressure</b> (volts) and <b>flow</b> (amps).</li>
      <li>Stuck? <b>🪄 Place a component for me</b> adds the next part you need. Then press <b>▶ Run test</b>!</li>
    </ol></div>`;
  $('#m-play').onclick = () => go('levels');
  $('#m-create').onclick = () => startEditor();
  $('#m-sandbox').onclick = () => startLevel(SANDBOX);
}

// ------------------------------------------------------------------ level map
function renderLevels() {
  const total = Object.entries(prog.stars).filter(([k]) => +k < 1000).reduce((a, [, b]) => a + b, 0);
  const custom = loadCustom();
  $('#screen-levels').innerHTML = `
    <div class="pagehead"><h1>Choose a challenge <small style="font-size:18px">★ ${total}/${LEVELS.length * 3}</small></h1></div>
    <div class="levelgrid">
      ${LEVELS.map(l => `<div class="card lvl ${unlocked(l) ? '' : 'locked'}" data-id="${l.id}"><div class="num">${l.id}</div><div class="em">${unlocked(l) ? l.emoji : '🔒'}</div><h3>${l.title}</h3>${stars(prog.stars[l.id] ?? 0)}</div>`).join('')}
      <div class="card lvl sandboxcard" data-id="0"><div class="em">🧪</div><h3>Sandbox</h3><div>Everything, unlimited</div></div>
    </div>
    ${account.state.user ? `<div class="pagehead" style="margin-top:26px"><h1 style="font-size:28px">Community</h1><button class="btn small go" id="l-community">🌍 Community levels</button></div>` : ''}
    <div class="pagehead" style="margin-top:26px"><h1 style="font-size:28px">My challenges</h1>
      <button class="btn small" id="l-import">📥 Import code</button><button class="btn small go" id="l-new">＋ Create</button></div>
    <div class="levelgrid">
      ${custom.length ? custom.map(c => { const bad = !!c.issues?.length; return `<div class="card lvl custom ${bad ? 'broken' : ''}" data-cid="${c.id}"><div class="em">🧪</div><h3>${esc(c.title || 'My challenge')}</h3>${bad ? `<div class="warn" style="font-size:13px">⚠ Needs fixing: ${esc(c.issues![0])}${c.issues!.length > 1 ? ` (+${c.issues!.length - 1} more)` : ''}</div>` : stars(prog.stars[c.id] ?? 0)}
        <div class="row"><button class="btn small go" data-a="play" ${bad ? 'disabled' : ''}>▶ Play</button><button class="btn small" data-a="edit" aria-label="Edit">✏️</button><button class="btn small" data-a="share" aria-label="Share" ${bad ? 'disabled' : ''}>📤</button>${account.state.user && !bad ? (c.publishedId ? '<button class="btn small alt" data-a="pub" aria-label="Update published level" title="Update the published level">🌍⟳</button><button class="btn small" data-a="unpub" aria-label="Unpublish" title="Remove from community levels">🌍✕</button>' : '<button class="btn small alt" data-a="pub" aria-label="Publish" title="Publish to community levels">🌍</button>') : ''}<button class="btn small" data-a="del" aria-label="Delete">🗑</button></div></div>`; }).join('')
        : '<div class="card" style="grid-column:1/-1">Nothing here yet. Build a circuit in the level editor and turn it into a challenge for friends to solve!</div>'}
    </div>
    <p style="text-align:center;color:#fff"><label><input type="checkbox" id="l-unlock" ${prog.unlockAll ? 'checked' : ''}> Unlock all levels</label></p>`;
  ($('#l-unlock') as HTMLInputElement).onchange = e => { prog.unlockAll = (e.target as HTMLInputElement).checked; saveProg(); renderLevels(); };
  $('#l-new').onclick = () => startEditor();
  const lc = document.getElementById('l-community'); if (lc) lc.onclick = () => go('community');
  $('#l-import').onclick = () => {
    const code = prompt('Paste a challenge code:'); if (!code) return;
    const spec = decodeSpec(code);
    if (!spec) { alert('Sorry, that code does not look like a challenge.'); return; }
    const l = loadCustom(); l.push(spec); saveCustom(l); renderLevels();
  };
  document.querySelectorAll<HTMLElement>('.lvl[data-id]').forEach(el => el.onclick = () => {
    const id = +el.dataset.id!; const l = id === 0 ? SANDBOX : LEVELS.find(x => x.id === id)!;
    if (unlocked(l) || id === 0) startLevel(l);
  });
  document.querySelectorAll<HTMLElement>('.lvl[data-cid]').forEach(el => {
    const spec = custom.find(c => c.id === +el.dataset.cid!)!;
    el.querySelectorAll<HTMLElement>('button').forEach(b => b.onclick = ev => {
      ev.stopPropagation();
      const a = b.dataset.a;
      if (a === 'play') startLevel(specToLevel(spec));
      else if (a === 'edit') startEditor(spec);
      else if (a === 'share') shareSpec(spec);
      else if (a === 'pub' || a === 'unpub') {
        const saved = (pid: number | undefined) => { saveCustom(loadCustom().map(c => c.id === spec.id ? { ...c, publishedId: pid } : c)); renderLevels(); };
        if (a === 'pub') communityUi.confirmPublish(spec, saved); else void communityUi.unpublish(spec, saved);
      }
      else if (a === 'del' && confirm('Delete this challenge?')) { saveCustom(loadCustom().filter(c => c.id !== spec.id)); renderLevels(); }
    });
  });
}

function shareSpec(spec: CustomSpec) {
  const code = encodeSpec(spec);
  navigator.clipboard?.writeText(code).catch(() => {});
  modal(`<h2>📤 Share this challenge</h2><p>Send this code to a friend. They paste it with <b>Import code</b> on the level map. (Copied to your clipboard if your browser allows.)</p><textarea readonly style="width:100%;height:110px;font-size:12px">${code}</textarea>`, [{ label: 'Done', cls: 'go' }]);
}

// ------------------------------------------------------------------ codex
function partDocCard(type: string, mini = false): string {
  const d = PART_DOCS[type], def = PARTS[type];
  if (mini) return `<div class="minipart"><div class="pic" data-icon="${type}"></div><div class="t"><b>${def.name}</b> = ${def.elec}<br>💧 ${d.water}<br>⚡ ${d.elec}</div></div>`;
  return `<div class="card pcard" id="codex-${type}">
    <div class="pic"><div data-icon="${type}"></div>${svg(d.symbol)}<div style="font-size:12px;margin-top:2px">schematic symbol</div></div>
    <div><h3>${def.name}</h3><div class="vs">= ${def.elec}</div>
    <dl><dt>💧 In water</dt><dd>${d.water}</dd><dt>⚡ In electronics</dt><dd>${d.elec}</dd><dt>📐 The rule</dt><dd>${d.rule}</dd>
    <dt>📏 Sizes</dt><dd>${d.sizes}<div>${def.variants.map(v => `<span class="chip">${v.label}</span>`).join('')}</div></dd>
    <dt>🏠 In real life</dt><dd>${d.real}</dd><dt>🤓 Fun fact</dt><dd>${d.fun}</dd></dl></div></div>`;
}
function fillIcons(root: HTMLElement, w: number, h: number) {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => {
    const t = el.dataset.icon!; el.appendChild(renderIcon(t, Math.floor(PARTS[t].variants.length / 2), w, h));
  });
}
/** Colour key for pipe pressure, with the real meaning of each end spelled out. */
function pressureKey(): string {
  return `<div class="pk-title">Pipe colour = pressure (voltage)</div>
    <div class="pk-bar"><i></i></div>
    <div class="pk-ticks"><span>below 0&nbsp;V</span><span>0&nbsp;V<br><small>ground</small></span><span>pump<br>voltage</span></div>
    <div class="pk-note">Blue pipes are at ground. Pink ones are pushed up to the pump's pressure. Every part the water passes through uses some up, so the colour fades back down. Droplet speed shows flow.</div>`;
}
function renderCodex() {
  $('#screen-codex').innerHTML = `
    <div class="codex"><div class="pagehead"><button class="btn small" id="c-back">← Back</button><h1>Parts guide &amp; big ideas</h1></div>
    <div class="card" style="margin-bottom:16px"><b>Pipe colour shows pressure:</b>
      <div class="pkey wide">${pressureKey()}</div>
      <p style="margin:10px 0 0"><b>Pressure</b> is voltage. It is always measured <i>between two places</i>, and in this game the starting point is the pump's − side, called <b>ground</b> or 0&nbsp;V (blue).
      Pipes on the pump's + side are pushed up towards pink. The colour of a pipe is how much pressure it has compared with ground, and when water passes through a part (a resistor, lamp, motor…) the colour <b>steps down</b>. That step is the pressure used up by the part, its voltage drop.
      The top of the scale is the biggest pump voltage in the circuit. Anything below ground (possible with AC pumps or inductors) turns green.</p>
      <p style="margin:8px 0 0"><b>Droplets</b> show flow (current): they move in the direction of flow and go faster when the current is bigger. No droplets means no current. Hover or touch anything to read its exact numbers.</p></div>
    <div class="lessons">${LESSONS.map(l => `<div class="card"><h3>${l.emoji} ${l.title}</h3><p>${l.text}</p></div>`).join('')}</div>
    <div class="pagehead"><h1 style="font-size:28px">The parts</h1></div>
    ${PART_ORDER.map(t => partDocCard(t)).join('')}</div>`;
  fillIcons($('#screen-codex'), 200, 120);
  $('#c-back').onclick = () => go(previous === 'codex' ? 'menu' : previous);
}
function openCodex(type?: string) {
  if (current !== 'codex') go('codex');
  if (type) setTimeout(() => document.getElementById('codex-' + type)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}

// ------------------------------------------------------------------ game
const game = new Game($('#board') as HTMLCanvasElement, $('#tip'));
const account = new Account();
const community = new Community(account);
const communityUi = mountCommunityUi({ community, screen: $('#screen-community'), play: l => startLevel(l), modal, closeModal });
account.onChange(s => { if (!s.user && current === 'community') go('levels'); else if (current === 'levels') renderLevels(); });
const a11y = mountA11y(game, $('#a11y'));
const diagramCard = document.createElement('div');
diagramCard.className = 'card diagram';
diagramCard.innerHTML = '<h4>📐 Circuit diagram <small style="font-weight:400;opacity:.7">live · standard symbols</small></h4><canvas id="diagram"></canvas><div class="hint">The same circuit as the board, drawn the way engineers draw it. It updates as you build.</div>';
game.setDiagram(diagramCard.querySelector('canvas'));
let trayDragging = false;
let placeNote = '';
const draft = { title: '', story: '', duration: 6, pulse: false, editingId: 0, note: '' };
/** The level-editor form is kept in localStorage too, so nothing typed is lost. */
const persistDraft = () => { try { store.set('hydro.draft', JSON.stringify({ title: draft.title, story: draft.story, duration: draft.duration, pulse: draft.pulse, editingId: draft.editingId })); } catch { /* full */ } };
/** Restore the editor form from storage, ignoring anything that is not the right kind of value. */
const parseDraft = (raw: string | null) => {
  try {
    const d = JSON.parse(raw ?? '{}');
    if (typeof d !== 'object' || d === null) return;
    if (typeof d.title === 'string') draft.title = d.title.slice(0, 40);
    if (typeof d.story === 'string') draft.story = d.story.slice(0, 2000);
    if (DURATIONS.includes(d.duration)) draft.duration = d.duration;
    if (typeof d.pulse === 'boolean') draft.pulse = d.pulse;
    if (Number.isInteger(d.editingId) && d.editingId >= 0) draft.editingId = d.editingId;
  } catch { /* ignore */ }
};
parseDraft(store.get('hydro.draft'));

function startLevel(l: Level) {
  placeNote = '';
  community.log('start', levelKey(l, false));
  game.loadLevel(l);
  $('#game-title').textContent = l.sandbox ? 'Sandbox' : l.custom ? l.title : `${l.id}. ${l.title}`;
  go('game');
  if (window.innerWidth < 760) game.setZoom(true); else game.setZoom(false);
  refresh();
  if (l.sandbox) showIntro(l, true);
  else if (l.custom || !prog.seen.includes(l.id)) { if (!l.custom) { prog.seen.push(l.id); saveProg(); } showIntro(l); }
}

function startEditor(spec?: CustomSpec) {
  draft.note = '';
  if (spec) {
    draft.title = spec.title; draft.story = spec.story; draft.duration = spec.duration; draft.pulse = spec.pulse; draft.editingId = spec.id;
    store.set('hydro.board.-1', JSON.stringify({ parts: spec.parts, wires: spec.wires, uid: 500 }));
  } else if (!store.get('hydro.board.-1')) { draft.title = ''; draft.story = ''; draft.editingId = 0; }
  persistDraft();
  game.loadLevel(EDITOR);
  $('#game-title').textContent = 'Level editor';
  go('game');
  if (window.innerWidth < 760) game.setZoom(true); else game.setZoom(false);
  refresh();
  if (!store.get('hydro.editorSeen')) {
    store.set('hydro.editorSeen', '1');
    modal(`<h2>🛠️ Make your own challenge</h2>
      <p style="margin:0 0 6px">Parts come in two kinds, marked in the tray:</p>
      <ul style="line-height:1.5;margin:0 0 8px"><li><b>⚡ INPUT</b>: pumps, taps, buttons and dials. They power the circuit or are controlled by the player.</li>
      <li><b>👁 OUTPUT</b>: lamps, LEDs, motors, gauges and meters. They show what the circuit does.</li></ul>
      <ol style="line-height:1.55"><li><b>Build a working circuit</b> with a pump (input), pipes and at least one output. This is your answer.</li>
      <li><b>Pick a 🎯 goal:</b> click an <b>output</b> on the board and tick “Make this a goal”. The game records what it does and turns that into the challenge's goals.</li>
      <li>Optional: tick <b>🎁 Player gets this part</b> to make the player place and wire it themselves.</li>
      <li>Name it and press <b>💾 Save challenge</b>. If something is wrong it is still saved, and we explain what to fix.</li></ol>`, [{ label: 'Got it', cls: 'go' }]);
  }
}

function showIntro(l: Level, light = false) {
  const first = l.id === 1;
  modal(`<h2>${l.emoji} ${esc(l.title)}</h2><p>${esc(l.story)}</p>
    ${l.objectives.length ? `<b>Goals</b><ul>${l.objectives.map(o => `<li>${esc(o.text)}</li>`).join('')}</ul>` : ''}
    ${first ? `<div class="learnbox"><b>Quick controls:</b> drag from a <b>round connector</b> to another to lay a pipe. Tap taps to flip them. When you think it works, press <b>▶ Run test</b>.</div>` : ''}
    ${light ? '' : l.newParts.length ? `<h3 style="margin-top:12px">New parts</h3>${l.newParts.map(t => partDocCard(t, true)).join('')}` : ''}`,
    [{ label: 'Let’s build!', cls: 'go' }]);
  fillIcons($('#modal-root'), 90, 60);
}

function refresh() { renderTray(); renderSide(); updateControls(); a11y.refresh(); }
game.onChange = refresh;
game.onProgress = f => { $('#bar-fill').style.width = Math.min(100, f * 100) + '%'; };
game.onTestDone = (r: TestResult) => {
  if (!r.pass) return;
  const id = game.level.id, gl = game.level;
  community.log('complete', levelKey(game.level, game.level === EDITOR), r.stars, gl.communityId ? { parts: game.userParts(), wires: game.board.wires.filter(w => !w.fixed) } : undefined);
  prog.stars[id] = Math.max(prog.stars[id] ?? 0, r.stars); saveProg();
  const idx = LEVELS.findIndex(l => l.id === id), next = idx >= 0 ? LEVELS[idx + 1] : undefined;
  modal(`<h2>🎉 Level complete!</h2>${stars(r.stars, 'bigstars')}
    <p style="text-align:center;margin:0">${r.stars < 2 ? '★★ for using only the parts you need. ' : ''}${r.stars < 3 ? '★★★ for getting it right the first time.' : 'Perfect!'}</p>
    <div class="learnbox"><b>🧠 What you learned</b><p style="margin:6px 0 0">${game.level.learn}</p></div>`,
    [{ label: 'Levels', fn: () => go('levels') }, { label: 'Keep tinkering' },
     ...(gl.communityId && community.signedIn ? [{ label: '⭐ Rate it', fn: () => void communityUi.details(gl.communityId!) }] : []),
     next ? { label: 'Next level ▶', cls: 'go', fn: () => startLevel(next) } : gl.communityId ? { label: 'More community levels', cls: 'go', fn: () => go('community') } : game.level.custom ? { label: 'More challenges', cls: 'go', fn: () => go('levels') } : { label: '🧪 Sandbox', cls: 'go', fn: () => startLevel(SANDBOX) }]);
};

// ---- tray
const iconCache = new Map<string, string>();
const iconUrl = (type: string, variant: number) => {
  const k = type + variant;
  if (!iconCache.has(k)) iconCache.set(k, renderIcon(type, variant, 120, 72).toDataURL());
  return iconCache.get(k)!;
};
const sandboxChoice = new Map<string, number>();

function renderTray() {
  if (trayDragging) return;
  const list = $('#trayList'); list.innerHTML = '';
  const lv = game.level;
  const items = lv.sandbox
    ? PART_ORDER.map(t => ({ type: t, variant: sandboxChoice.get(t) ?? 0, n: Infinity, pick: true }))
    : lv.inventory.map(i => ({ type: i.type, variant: i.variant, n: i.n, pick: false }));
  if (!items.length) list.innerHTML = '<div class="tray-empty">No extra parts in this level: just lay pipes between the connectors!</div>';
  for (const it of items) {
    const def = PARTS[it.type], rem = game.remaining(it.type, it.variant);
    const el = document.createElement('div'); el.className = 'tcard' + (rem <= 0 ? ' empty' : '');
    const role = game.level === EDITOR ? partRole(it.type) : null;
    el.innerHTML = `${role ? `<div class="role ${role}" role="img" title="${MARKS[role].label}: ${MARKS[role].text}" aria-label="${MARKS[role].label}">${MARKS[role].icon}</div>` : ''}${it.n !== Infinity ? `<div class="cnt">×${rem}</div>` : ''}<img src="${iconUrl(it.type, it.variant)}" width="120" height="72" alt=""><div class="tn">${def.name}</div><div class="te">${def.elec}</div>
      <div class="tv">${def.variants[it.variant].label}</div>`;
    if (it.pick && def.variants.length > 1) {
      const sel = document.createElement('select');
      def.variants.forEach((v, k) => sel.add(new Option(v.label, String(k), false, k === it.variant)));
      sel.onpointerdown = e => e.stopPropagation();
      sel.onclick = e => e.stopPropagation();
      sel.onchange = () => { sandboxChoice.set(it.type, +sel.value); renderTray(); };
      el.querySelector('.tv')!.replaceWith(sel);
    }
    // mouse: drag onto the board. touch: tap to add (so the tray can still scroll)
    el.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch' && rem > 0 && e.button === 0 && !(e.target as HTMLElement).closest('select')) { el.dataset.mouse = '1'; beginTrayDrag(e, it.type, it.variant, el); } });
    el.addEventListener('click', () => {
      if (el.dataset.mouse) { delete el.dataset.mouse; return; }
      if (rem > 0 && game.autoPlace(it.type, it.variant)) refresh();
    });
    list.appendChild(el);
  }
}

function beginTrayDrag(e: PointerEvent, type: string, variant: number, card: HTMLElement) {
  e.preventDefault();
  trayDragging = true;
  const ghost = document.createElement('img'); ghost.src = iconUrl(type, variant); ghost.className = 'ghostdrag'; ghost.width = 120;
  document.body.appendChild(ghost);
  const sx = e.clientX, sy = e.clientY; let moved = false;
  const place = (x: number, y: number) => { ghost.style.left = x + 'px'; ghost.style.top = y + 'px'; };
  place(e.clientX, e.clientY);
  const mv = (ev: PointerEvent) => {
    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) moved = true;
    const over = game.trayDrag(type, variant, ev.clientX, ev.clientY);
    ghost.style.display = over ? 'none' : 'block'; place(ev.clientX, ev.clientY);
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
    ghost.remove(); trayDragging = false;
    if (moved) { game.trayDrag(type, variant, ev.clientX, ev.clientY); game.trayDrop(type, variant); game.cancelGhost(); }
    else { game.cancelGhost(); if (card.isConnected) game.autoPlace(type, variant); }
    refresh();
  };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}

// ---- side panel
function renderSide() {
  const lv = game.level, r = game.result, isEd = lv === EDITOR;
  const goals = isEd ? game.board.parts.filter(p => p.watch && watchKey(p.type)).length : 0;
  let h = '';
  if (isEd) {
    const sp = game.selectedPart(), spRole = sp ? partRole(sp.type) : null;
    const roleTag = spRole ? `<span class="role ${spRole}" role="img" title="${MARKS[spRole].label}: ${MARKS[spRole].text}" aria-label="${MARKS[spRole].label}">${MARKS[spRole].icon}</span>` : '';
    const why = spRole === 'input' ? 'This is an <b>input</b>: it powers the circuit or is controlled by the player, so it can’t be a goal.'
      : spRole === null ? 'This part sits in between. You can watch it as a goal, but goals are normally <b>outputs</b>: a lamp, LED, motor, gauge or meter.' : '';
    const pick = sp
      ? `<div class="edpick on"><b>Selected: ${PARTS[sp.type].name}</b> ${roleTag}
          <label class="chk"><input type="checkbox" id="ed-give" ${sp.give ? 'checked' : ''}> 🎁 Player gets this part</label>
          ${watchKey(sp.type) ? `<label class="chk"><input type="checkbox" id="ed-watch" ${sp.watch ? 'checked' : ''}> 🎯 Make this a goal</label>` : ''}
          ${why ? `<div class="hint">${why}</div>` : ''}</div>`
      : `<div class="edpick"><b>Goals and parts for the player</b><div class="hint">Click a part on the board. Its 🎯 goal and 🎁 tick-boxes appear here. <b>Goals can only be outputs</b> (👁 lamp, LED, motor, gauge, meter).</div></div>`;
    h += `<div class="card mission"><h3>🛠️ Level editor</h3>
      ${pick}
      <label class="fld">Title<input id="ed-title" maxlength="40" value="${esc(draft.title)}" placeholder="My cool circuit"></label>
      <label class="fld">Story / instructions<textarea id="ed-story" rows="3" placeholder="What should the player build?">${esc(draft.story)}</textarea></label>
      <label class="fld">Test length <select id="ed-dur">${DURATIONS.map(d => `<option ${d === draft.duration ? 'selected' : ''} value="${d}">${d} seconds</option>`).join('')}</select></label>
      <label class="chk"><input type="checkbox" id="ed-pulse" ${draft.pulse ? 'checked' : ''}> Taps &amp; buttons: OFF, then ON, then OFF again (otherwise ON all test)</label>
      <div class="row"><button class="btn small go" id="ed-save">💾 Save challenge</button><button class="btn small" id="ed-clear">🧹 New</button></div>
      ${draft.note ? `<div class="warn" style="margin-top:8px">${esc(draft.note).replace(/\n/g, '<br>')}</div>` : ''}
      <div class="hint"><b>How to make a challenge</b><ol class="edsteps">
        <li>Build a circuit that works, using the parts tray and pipes.</li>
        <li><b>Pick a goal:</b> goals are <b>outputs</b> (👁 lamp, LED, motor, gauge or meter). Click one on the board, then tick <b>🎯 Make this a goal</b> in the box at the top of this panel. The game records what it does and makes that the player's target. Inputs (⚡ pumps, taps, buttons, dials) can't be goals.</li>
        <li>Optional: click a part and tick <b>🎁 Player gets this part</b> to hand it to the player instead of leaving it locked in place.</li>
        <li>Press <b>Save challenge</b>. If something is wrong it still saves, and tells you what to fix.</li></ol>
        <div class="goalcount ${goals ? 'ok' : ''}">🎯 Goals chosen: <b>${goals}</b>${goals ? '' : ' (none yet)'}</div></div></div>`;
  } else {
    h += `<div class="card mission"><h3>${lv.emoji} ${esc(lv.title)}</h3><p>${esc(lv.story)}</p>`;
    if (lv.objectives.length) {
      h += `<b>Goals</b><ul class="goals">${lv.objectives.map((o, k) => `<li class="${r ? (r.results[k].ok ? 'ok' : 'bad') : ''}">${esc(o.text)}</li>`).join('')}</ul>`;
      if (r?.blown.length) h += `<div class="warn">💥 Burnt out: ${esc([...new Set(r.blown)].join(', '))}. Parts have limits!</div>`;
      else if (r && !r.pass) h += `<div class="warn">Not quite yet. Check the red ✘ goals, then tweak your circuit and test again.</div>`;
      if (r && !r.pass && game.diag?.messages.length) h += game.diag.messages.map(m => `<div class="hintbox" style="background:#fff1d6;border-color:#ff9f1a">${esc(m)}</div>`).join('');
      if (r?.pass) h += `<div class="hintbox" style="background:#d4fbe3;border-color:#2ecc71">✅ All goals met! ${stars(r.stars)}</div>`;
      const none = !lv.solution.parts.length;
      h += `<div class="row"><button class="btn small go" id="b-place" ${none ? 'disabled' : ''}>🪄 ${none ? 'Just pipes needed here' : 'Place a component for me'}</button></div>`;
      if (placeNote) h += `<div class="hintbox">${esc(placeNote)}</div>`;
    }
    h += '</div>';
  }

  const sel = game.selection;
  if (sel?.kind === 'part') {
    const p = game.board.parts.find(q => q.id === sel.id);
    if (p) {
      const def = PARTS[p.type], d = PART_DOCS[p.type];
      h += `<div class="card sel"><h4>${def.name}</h4><div class="elec">= ${def.elec} · ${def.variants[p.variant].label}${p.fixed ? ' · 🔒 fixed' : ''}</div>${svg(d.symbol)}
        <div class="read" id="live"></div>
        ${p.type === 'rheostat' ? `<label>Dial: <input type="range" id="dial" min="0" max="1" step="0.01" value="${p.dial ?? 0.5}"></label>` : ''}
        ${p.type === 'switch' ? `<div class="row"><button class="btn small" id="b-toggle">${p.on ? 'Shut the tap' : 'Open the tap'}</button></div>` : ''}
        <div class="hint">💧 ${d.water.split('. ')[0]}.</div>
        <div class="row">${p.fixed ? '' : '<button class="btn small" id="b-rot">⟳ Rotate</button><button class="btn small" id="b-del">🗑 Remove</button>'}<button class="btn small alt" id="b-learn">📖 Learn more</button></div></div>`;
    }
  } else if (sel?.kind === 'wire') {
    h += `<div class="card sel"><h4>Pipe</h4><div class="elec">= wire</div><div class="read" id="live"></div>
      <div class="hint">Pipes carry water (current) from one part to the next. Pipe colour shows the pressure (voltage).</div>
      <div class="row"><button class="btn small" id="b-bend">↪ Change bend</button><button class="btn small" id="b-del">🗑 Remove</button></div></div>`;
  }
  const key = isEd ? `<div class="edkey"><b>Key</b>${(Object.keys(MARKS) as (keyof typeof MARKS)[]).map(k => `<div><span class="role ${k === 'input' || k === 'output' ? k : ''}">${MARKS[k].icon}</span> <b>${MARKS[k].label}</b>: ${MARKS[k].text}</div>`).join('')}<div class="hint">Hover over a part on the board to see its marks explained.</div></div>` : '';
  h += `<div class="card sel tipcard"><h4>Tip</h4>${key}<div class="hint">Tap a part or pipe to learn about it. Drag parts to move them. Drag from a round connector to lay a pipe. Hover or touch for live pressure and flow readings.</div><div class="pkey">${pressureKey()}</div></div>`;
  const keepFocus = document.activeElement?.id;
  $('#side').innerHTML = h;
  const on = (id: string, fn: () => void) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('b-place', () => { placeNote = game.placeNext(); renderSide(); });
  on('b-rot', () => game.rotateSelection());
  on('b-del', () => game.deleteSelection());
  on('b-bend', () => game.flipSelectedPipe());
  on('b-learn', () => { const p = game.selectedPart(); if (p) openCodex(p.type); });
  on('b-toggle', () => { const p = game.selectedPart(); if (p) game.toggle(p); });
  const dial = document.getElementById('dial') as HTMLInputElement | null;
  if (dial) dial.oninput = () => { const p = game.selectedPart(); if (p) game.setDial(p.id, +dial.value); };
  if (isEd) bindEditor();
  const side = $('#side'); side.insertBefore(diagramCard, side.children[1] ?? null);
  if (keepFocus) document.getElementById(keepFocus)?.focus();
  updateLive();
}

function bindEditor() {
  const $i = (id: string) => document.getElementById(id) as HTMLInputElement;
  $i('ed-title').oninput = e => { draft.title = (e.target as HTMLInputElement).value; persistDraft(); };
  $i('ed-story').oninput = e => { draft.story = (e.target as HTMLInputElement).value; persistDraft(); };
  $i('ed-dur').onchange = e => { draft.duration = +(e.target as HTMLSelectElement).value; persistDraft(); };
  $i('ed-pulse').onchange = e => { draft.pulse = (e.target as HTMLInputElement).checked; persistDraft(); };
  $i('ed-clear').onclick = () => { if (confirm('Clear the editor and start a new challenge?')) { draft.title = ''; draft.story = ''; draft.editingId = 0; draft.note = ''; persistDraft(); game.clearBoard(); } };
  $i('ed-save').onclick = saveDraft;
  const p = game.selectedPart();
  const g = document.getElementById('ed-give') as HTMLInputElement | null, w = document.getElementById('ed-watch') as HTMLInputElement | null;
  if (g && p) g.onchange = () => { p.give = g.checked; if (p.give) p.watch = false; game.rebuild(); };
  if (w && p) w.onchange = () => { p.watch = w.checked; if (p.watch) p.give = false; game.rebuild(); renderSide(); };
}

function saveDraft() {
  const parts = game.board.parts.map(p => ({ ...p, on: undefined, fixed: undefined }));
  const wires = game.board.wires.map(w => ({ ...w, fixed: undefined }));
  // A challenge is always saved. If it cannot work yet, the reasons are kept with it and shown to the author.
  const issues: string[] = [];
  let checks: CustomSpec['checks'] = [];
  const taken = new Set(loadCustom().map(c => c.id));
  let id = draft.editingId;
  if (!id) { id = 1000 + (Date.now() % 1_999_000); while (taken.has(id)) id++; }   // below the community id range, and never one already in use
  const make = (c: CustomSpec['checks']): CustomSpec => ({ id, title: draft.title.trim() || 'My challenge', story: draft.story.trim(), duration: draft.duration, pulse: draft.pulse, parts, wires, checks: c });
  if (!parts.some(p => p.type === 'pump' || p.type === 'acpump')) issues.push('Your circuit needs a pump (a ⚡ input) to power it.');
  if (!wires.length) issues.push('Lay some pipes between the parts first.');
  if (!issues.length) {
    let ok = false;
    for (const tol of [1, 2, 3.5]) {
      const rec = recordChecks({ parts, wires, duration: draft.duration, pulse: draft.pulse }, tol);
      if (rec.error) { issues.push(rec.error); break; }
      if (rec.blown.length) { issues.push('Something burns out in your circuit! Fix that first. A challenge must be solvable safely.'); break; }
      if (selfTest(specToLevel(make(rec.checks)))) { checks = rec.checks; ok = true; break; }
    }
    if (!ok && !issues.length) issues.push('That circuit is too lively to turn into stable goals (try a longer test, or steadier parts).');
  }
  const spec: CustomSpec = { ...make(issues.length ? [] : checks), ...(issues.length ? { issues } : {}) };
  const list = loadCustom().filter(c => c.id !== spec.id); list.unshift(spec); saveCustom(list);
  draft.editingId = spec.id; draft.note = issues.join('\n'); persistDraft();
  if (issues.length) {
    modal(`<h2>💾 Saved, but it doesn’t work yet</h2><p><b>${esc(spec.title)}</b> is in <b>My challenges</b>, but it can’t be played or shared until you fix:</p><ul>${issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`,
      [{ label: 'Keep editing', cls: 'go' }]);
  } else {
    modal(`<h2>💾 Saved!</h2><p><b>${esc(spec.title)}</b> is in <b>My challenges</b> with ${spec.checks.length} goals:</p><ul>${spec.checks.map(c => `<li>${esc(c.text)}</li>`).join('')}</ul>`,
      [{ label: 'Keep editing' }, { label: '📤 Share code', fn: () => shareSpec(spec) }, { label: '▶ Play it', cls: 'go', fn: () => startLevel(specToLevel(spec)) }]);
  }
  refresh();
}

function updateLive() {
  const el = document.getElementById('live'); if (!el) return;
  const sel = game.selection, c = game.circuit;
  if (sel?.kind === 'part') {
    const p = game.board.parts.find(q => q.id === sel.id), rt = p && c.rt.get(p.id);
    if (!p || !rt) return;
    let t = p.type === 'nmos' ? `Gate pressure: ${rt.vg.toFixed(2)} V<br>` : p.type === 'bjt' ? `Base pressure: ${rt.vg.toFixed(2)} V<br>Base trickle: ${fmtSI(rt.i2, 'A')}<br>` : `Pressure across: ${fmtSI(rt.v, 'V')}<br>`;
    t += `Flow: ${fmtSI(rt.i, 'A')}<br>`;
    if (p.type === 'transformer') t += `Secondary: ${fmtSI(rt.v2, 'V')}, ${fmtSI(rt.i2, 'A')}<br>`;
    if (!['voltmeter', 'ammeter', 'pump', 'acpump', 'transformer'].includes(p.type)) t += `Power: ${fmtSI(Math.abs(rt.v * rt.i), 'W')}`;
    if (p.type === 'lamp' || p.type === 'led') t += `<br>Brightness: ${Math.round(rt.b * 100)}%`;
    if (p.type === 'rheostat') t += `<br>Resistance now: ${fmtSI(20 + 480 * (p.dial ?? 0.5), 'Ω')}`;
    if (rt.blown) t += '<br>💥 BURNT OUT';
    el.innerHTML = t;
  } else if (sel?.kind === 'wire') {
    const w = game.board.wires.find(q => q.id === sel.id); if (!w) return;
    el.innerHTML = `Pressure: ${c.termV(w.a.part, w.a.term).toFixed(2)} V<br>Flow: ${fmtSI(c.wireI.get(w.id) ?? 0, 'A')}`;
  }
}
setInterval(updateLive, 150);

function updateControls() {
  const run = $('#btn-run') as HTMLButtonElement;
  const has = game.level.scenario.duration > 0;
  run.style.display = has ? '' : 'none';
  run.textContent = game.test ? '■ Stop test' : '▶ Run test';
  $('.bar').classList.toggle('show', !!game.test);
}

$('#btn-run').onclick = () => { if (game.test) game.cancelTest(); else game.runTest(); };
$('#btn-clear').onclick = () => { if (confirm('Remove all your parts and pipes from this board?')) game.clearBoard(); };
$('#btn-zoom').onclick = () => game.setZoom(!game.zoomed);
$('#btn-back').onclick = () => { game.cancelTest(); go('levels'); };

// ---- global header (on every page)
$('#nav-home').onclick = () => { game.cancelTest(); go('menu'); };
$('#nav-levels').onclick = () => { game.cancelTest(); go('levels'); };
$('#nav-create').onclick = () => { game.cancelTest(); startEditor(); };
$('#nav-guide').onclick = () => { game.cancelTest(); openCodex(); };

// ------------------------------------------------------------------ boot
renderMenu(); renderCodex();
// optional Google sign-in + saving to the server (hidden unless the server offers it)
mountAccountUi({ account, button: $('#nav-account'), root: $('#modal-root') });
void account.init();
window.addEventListener('pagehide', () => { void account.flush(); });
window.addEventListener('online', () => { void account.sync(); });
go('menu');
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register(new URL('../sw.js', location.href).pathname).catch(() => {});

// Developer shortcut (development builds only): ?demo=N loads level N with its reference solution already built.
const demo = import.meta.env.PROD ? null : new URLSearchParams(location.search).get('demo');
if (demo) {
  const l = LEVELS.find(x => x.id === +demo);
  if (l) {
    prog.unlockAll = true; prog.seen = LEVELS.map(x => x.id);
    store.remove('hydro.board.' + l.id);
    game.loadLevel(l);
    boardFrom(l, l.solution.parts, l.solution.wires).parts.filter(p => !p.fixed).forEach(p => game.board.parts.push(p));
    boardFrom(l, [], l.solution.wires).wires.forEach(w => game.board.wires.push(w));
    $('#game-title').textContent = `${l.id}. ${l.title}`; go('game'); if (window.innerWidth < 760) game.setZoom(true); game.rebuild(); refresh();
    if (new URLSearchParams(location.search).get('run')) game.runTest();
  }
}

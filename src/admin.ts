// The admin area: statistics, moderation of community levels and reviews, users, the activity log and the audit log.
// Everything is fetched from /api/admin/*, which the server only answers for addresses in ADMIN_EMAILS.
import { Account, loadGoogleIdentity, GoogleIdentity } from './account';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const when = (ms: number) => new Date(ms).toLocaleString();
const PAGE = 50;

interface Who { id: number; name: string; email: string }
interface LevelRow { id: number; title: string; story: string; status: 'live' | 'hidden'; createdAt: number; author: Who; plays: number; completions: number; ratingAvg: number | null; ratingCount: number; reportCount: number }
interface Stats { users: number; levelsLive: number; levelsHidden: number; ratings: number; reportsOpen: number; last24h: { starts: number; completes: number; activeUsers: number };
  daily: { day: string; starts: number; completes: number; users: number }[]; topLevels: { level: string; starts: number; completes: number; players: number }[] }

type Tab = 'overview' | 'levels' | 'reports' | 'users' | 'activity' | 'log';
const TABS: [Tab, string][] = [['overview', '📊 Overview'], ['levels', '🧪 Levels'], ['reports', '🚩 Reports'], ['users', '👥 Users'], ['activity', '📜 Activity'], ['log', '🗒 Audit log']];

export interface AdminOpts { account?: Account; loadGoogle?: (doc: Document) => Promise<GoogleIdentity> }

export function mountAdmin(root: HTMLElement, opts: AdminOpts = {}) {
  const account = opts.account ?? new Account();
  const loadGoogle = opts.loadGoogle ?? loadGoogleIdentity;
  let tab: Tab = 'overview';
  let dev = false;   // the server runs with ADMIN_DEV=1: no sign-in needed

  const api = async <T,>(method: string, path: string, body?: unknown) => account.call<T & { error?: string }>(method, path, body);
  const fail = (r: { status: number; data: { error?: string } | null }) => r.status === 0 ? 'Could not reach the server.' : r.status === 403 ? 'Not allowed.' : esc(r.data?.error ?? 'Something went wrong.');

  function view() {
    const u = account.state.user;
    if (dev) return shell();
    if (!account.state.available) { root.innerHTML = '<div class="card">Sign-in is not available on this server.</div>'; return; }
    if (!u) return signIn();
    if (!u.isAdmin) { root.innerHTML = `<div class="card" role="alert"><h2>Admins only</h2><p>You are signed in as ${esc(u.email)}, which is not on the admin list.</p><p><a class="btn" href="../play/">Back to the game</a></p></div>`; return; }
    shell();
  }

  function signIn() {
    root.innerHTML = `<div class="card"><h2>Sign in</h2><p>Use the Google account that is on the admin list.</p><div id="admin-google"></div><p id="admin-err" role="alert" class="warn" ${account.state.error ? '' : 'hidden'}>${esc(account.state.error)}</p></div>`;
    const err = root.querySelector('#admin-err') as HTMLElement;
    loadGoogle(document).then(g => {
      g.initialize({ client_id: account.state.clientId!, callback: r => { void account.signIn(r.credential); } });
      g.renderButton(root.querySelector('#admin-google') as HTMLElement, { theme: 'outline', size: 'large' });
    }).catch(() => { err.textContent = 'Google’s sign-in could not be loaded.'; err.hidden = false; });
  }

  function shell() {
    root.innerHTML = `${dev ? '<p class="devbanner" role="note">⚠ Development mode: no sign-in needed here because ADMIN_EMAILS is not set.</p>' : ''}<div class="admintabs" role="tablist" aria-label="Admin sections">${TABS.map(([k, l]) => `<button role="tab" id="tab-${k}" aria-selected="${k === tab}" aria-controls="adminpane" data-tab="${k}" class="btn small ${k === tab ? 'go' : ''}">${l}</button>`).join('')}</div>
      <div id="adminpane" role="tabpanel" aria-live="polite"></div>`;
    root.querySelectorAll<HTMLElement>('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab as Tab; shell(); });
    const pane = root.querySelector('#adminpane') as HTMLElement;
    pane.setAttribute('aria-labelledby', 'tab-' + tab);
    ({ overview, levels, reports, users, activity, log } as Record<Tab, (p: HTMLElement) => void>)[tab](pane);
  }

  const table = (heads: string[], rows: string[][]) => `<div class="tablewrap"><table class="admintable"><thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${heads.length}">Nothing to show.</td></tr>`}</tbody></table></div>`;
  const pager = (el: HTMLElement, offset: number, total: number, go: (o: number) => void) => {
    el.innerHTML = `<button class="btn small" data-p="-1" ${offset <= 0 ? 'disabled' : ''}>← Previous</button> <span>${total ? offset + 1 : 0}–${Math.min(total, offset + PAGE)} of ${total}</span> <button class="btn small" data-p="1" ${offset + PAGE >= total ? 'disabled' : ''}>Next →</button>`;
    el.querySelectorAll<HTMLElement>('[data-p]').forEach(b => b.onclick = () => go(offset + +b.dataset.p! * PAGE));
  };
  const loading = (p: HTMLElement) => { p.innerHTML = '<p>Loading…</p>'; };

  // ------------------------------------------------------------ overview
  async function overview(p: HTMLElement) {
    loading(p);
    const r = await api<Stats>('GET', '/api/admin/stats');
    if (!r.ok || !r.data) { p.innerHTML = `<p class="warn" role="alert">${fail(r)}</p>`; return; }
    const s = r.data, max = Math.max(1, ...s.daily.map(d => d.starts));
    const bar = (v: number, i: number, cls: string, off: number) => `<rect class="${cls}" x="${i * 20 + off}" y="${100 - (v / max) * 100}" width="8" height="${(v / max) * 100}"/>`;
    p.innerHTML = `<div class="statgrid">
        ${[['Players', s.users], ['Levels live', s.levelsLive], ['Levels hidden', s.levelsHidden], ['Ratings', s.ratings], ['Levels with reports', s.reportsOpen]].map(([l, v]) => `<div class="card stat"><b>${v}</b><span>${l}</span></div>`).join('')}
      </div>
      <h2>Last 24 hours</h2><p>${s.last24h.starts} levels started · ${s.last24h.completes} completed · ${s.last24h.activeUsers} active players</p>
      <h2>Last 30 days</h2>
      <svg class="chart" viewBox="0 0 ${s.daily.length * 20} 104" role="img" aria-label="Levels started and completed per day">${s.daily.map((d, i) => bar(d.starts, i, 'b-start', 0) + bar(d.completes, i, 'b-done', 9)).join('')}</svg>
      <p class="legend"><span class="sw b-start"></span> started <span class="sw b-done"></span> completed</p>
      <details><summary>Show the numbers</summary>${table(['Day', 'Started', 'Completed', 'Players'], s.daily.map(d => [esc(d.day), String(d.starts), String(d.completes), String(d.users)]))}</details>
      <h2>Most played</h2>${table(['Level', 'Started', 'Completed', 'Players'], s.topLevels.map(t => [esc(t.level), String(t.starts), String(t.completes), String(t.players)]))}
      <p class="cm-note">L = built-in level, U = community level, C = a player’s own level.</p>`;
  }

  // ------------------------------------------------------------ levels
  let lvStatus = 'all', lvOffset = 0;
  async function levels(p: HTMLElement) {
    p.innerHTML = `<form class="filters"><label>Show <select id="lv-status">${['all', 'live', 'hidden', 'reported'].map(s => `<option ${s === lvStatus ? 'selected' : ''}>${s}</option>`).join('')}</select></label></form><div id="lv-list">Loading…</div><div id="lv-pager" class="pager"></div><div id="lv-detail"></div>`;
    (p.querySelector('#lv-status') as HTMLSelectElement).onchange = e => { lvStatus = (e.target as HTMLSelectElement).value; lvOffset = 0; shell(); };
    const r = await api<{ levels: LevelRow[]; total: number }>('GET', `/api/admin/levels?status=${lvStatus}&limit=${PAGE}&offset=${lvOffset}`);
    const list = p.querySelector('#lv-list') as HTMLElement;
    if (!r.ok || !r.data) { list.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    list.innerHTML = table(['Level', 'Author', 'Status', 'Rating', 'Played', 'Reports', ''], r.data.levels.map(l => [
      `<b>${esc(l.title)}</b>`, `${esc(l.author.name)}<br><small>${esc(l.author.email)}</small>`, `<span class="role ${l.status === 'live' ? 'output' : 'input'}">${l.status}</span>`,
      l.ratingAvg === null ? '–' : `${l.ratingAvg.toFixed(1)} (${l.ratingCount})`, `${l.plays} / ${l.completions} done`, l.reportCount ? `<b class="bad">${l.reportCount}</b>` : '0',
      `<button class="btn small" data-open="${l.id}">Open</button>`]));
    list.querySelectorAll<HTMLElement>('[data-open]').forEach(b => b.onclick = () => void levelDetail(p.querySelector('#lv-detail') as HTMLElement, +b.dataset.open!));
    pager(p.querySelector('#lv-pager') as HTMLElement, lvOffset, r.data.total, o => { lvOffset = o; shell(); });
  }

  interface Rep { id: number; userId: number; name: string | null; email: string | null; reason: string; at: number; clearedAt: number | null; clearedAction: string | null; clearedByName: string | null }
  const repLine = (x: Rep) => `<li>${esc(x.name)} &lt;${esc(x.email)}&gt;, ${when(x.at)}: “${esc(x.reason)}” ${x.clearedAt === null ? '<span class="role input">open</span>' : `<span class="role">cleared: ${esc(x.clearedAction)}${x.clearedByName ? ' by ' + esc(x.clearedByName) : ''}, ${when(x.clearedAt)}</span>`}</li>`;

  async function levelDetail(el: HTMLElement, id: number) {
    el.innerHTML = 'Loading…';
    const r = await api<{ level: LevelRow; spec: { parts: unknown[]; checks: { text: string }[] }; ratings: { userId: number; name: string; email: string; stars: number; review: string; at: number }[]; reports: Rep[] }>('GET', `/api/admin/levels/${id}`);
    if (!r.ok || !r.data) { el.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    const { level: l, spec, ratings, reports } = r.data;
    const open = reports.filter(x => x.clearedAt === null).length;
    const buttons = open
      ? `<b>${open} open report${open === 1 ? '' : 's'}: decide what to do.</b>
         ${l.status === 'live' ? '<button class="btn small" id="res-hide">🙈 Hide level</button>' : '<button class="btn small go" id="toggle">👁 Unhide</button><button class="btn small" id="res-hide">Keep hidden</button>'}
         <button class="btn small" id="res-delete">🗑 Delete level</button><button class="btn small go" id="res-ignore">✓ Ignore reports</button>`
      : `<button class="btn small ${l.status === 'live' ? '' : 'go'}" id="toggle">${l.status === 'live' ? '🙈 Hide' : '👁 Unhide'}</button><button class="btn small" id="dellevel">🗑 Delete level</button>`;
    el.innerHTML = `<div class="card detail"><h3>${esc(l.title)} <small>#${l.id} · ${l.status}</small></h3><p>${esc(l.story)}</p>
      <p><small>${spec.parts.length} parts · goals: ${spec.checks.map(c => esc(c.text)).join('; ') || 'none'}</small></p>
      <h4>Reports (${reports.length}, ${open} open)</h4>${reports.length ? `<ul>${reports.map(repLine).join('')}</ul><p class="cm-note">Hiding, deleting or ignoring keeps the reports and marks them cleared.</p>` : '<p>None.</p>'}
      <h4>Ratings and reviews (${ratings.length})</h4>${ratings.length ? `<ul>${ratings.map(x => `<li>${'★'.repeat(x.stars)}${'☆'.repeat(5 - x.stars)} ${esc(x.name)} &lt;${esc(x.email)}&gt; ${x.review ? `“${esc(x.review)}”` : ''} <button class="btn small" data-delrating="${x.userId}">Delete</button></li>`).join('')}</ul>` : '<p>None.</p>'}
      <div class="row">${buttons}</div>
      <p id="detail-msg" role="status"></p></div>`;
    const msg = (m: string) => { (el.querySelector('#detail-msg') as HTMLElement).textContent = m; };
    const on = (sel: string, fn: () => Promise<void>) => { const b = el.querySelector(sel) as HTMLElement | null; if (b) b.onclick = () => void fn(); };
    const done = (x: { ok: boolean; status: number; data: { error?: string } | null }) => { if (x.ok) shell(); else msg(fail(x)); };
    const resolve = (action: string) => async () => {
      if (action === 'delete' && !confirm(`Delete “${l.title}” and all its ratings? The reports are kept, marked cleared. This cannot be undone.`)) return;
      done(await api('POST', `/api/admin/levels/${id}/reports/resolve`, { action }));
    };
    on('#res-hide', resolve('hide')); on('#res-delete', resolve('delete')); on('#res-ignore', resolve('ignore'));
    on('#toggle', async () => done(await api('POST', `/api/admin/levels/${id}/status`, { status: l.status === 'live' ? 'hidden' : 'live' })));
    on('#dellevel', async () => {
      if (!confirm(`Delete “${l.title}” and all its ratings? This cannot be undone.`)) return;
      done(await api('DELETE', `/api/admin/levels/${id}`));
    });
    el.querySelectorAll<HTMLElement>('[data-delrating]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this rating and review?')) return;
      const x = await api('DELETE', `/api/admin/levels/${id}/ratings/${b.dataset.delrating}`); if (x.ok) void levelDetail(el, id); else msg(fail(x));
    });
  }

  // ------------------------------------------------------------ reports
  let rpState = 'open', rpOffset = 0;
  async function reports(p: HTMLElement) {
    p.innerHTML = `<form class="filters"><label>Show <select id="rp-state">${['open', 'cleared', 'all'].map(s => `<option ${s === rpState ? 'selected' : ''}>${s}</option>`).join('')}</select></label></form><div id="rp-list">Loading…</div><div id="rp-pager" class="pager"></div><div id="rp-detail"></div>`;
    (p.querySelector('#rp-state') as HTMLSelectElement).onchange = e => { rpState = (e.target as HTMLSelectElement).value; rpOffset = 0; shell(); };
    const r = await api<{ reports: { id: number; levelId: number; levelTitle: string; levelStatus: string; name: string | null; email: string | null; reason: string; at: number; clearedAt: number | null; clearedAction: string | null; clearedByName: string | null }[]; total: number }>('GET', `/api/admin/reports?state=${rpState}&limit=${PAGE}&offset=${rpOffset}`);
    const list = p.querySelector('#rp-list') as HTMLElement;
    if (!r.ok || !r.data) { list.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    list.innerHTML = table(['Reported', 'Level', 'By', 'Reason', 'Status', ''], r.data.reports.map(x => [
      when(x.at), `<b>${esc(x.levelTitle)}</b><br><small>#${x.levelId} · ${esc(x.levelStatus)}</small>`, `${esc(x.name)}<br><small>${esc(x.email)}</small>`, esc(x.reason),
      x.clearedAt === null ? '<span class="role input">open</span>' : `<span class="role">cleared: ${esc(x.clearedAction)}</span><br><small>${esc(x.clearedByName)} ${when(x.clearedAt)}</small>`,
      x.levelStatus === 'deleted' ? '' : `<button class="btn small ${x.clearedAt === null ? 'go' : ''}" data-review="${x.levelId}">${x.clearedAt === null ? 'Review' : 'Open'}</button>`]));
    list.querySelectorAll<HTMLElement>('[data-review]').forEach(b => b.onclick = () => void levelDetail(p.querySelector('#rp-detail') as HTMLElement, +b.dataset.review!));
    pager(p.querySelector('#rp-pager') as HTMLElement, rpOffset, r.data.total, o => { rpOffset = o; shell(); });
  }

  // ------------------------------------------------------------ users
  let usQ = '', usOffset = 0;
  async function users(p: HTMLElement) {
    p.innerHTML = `<form class="filters" id="us-form"><label>Search <input id="us-q" type="search" value="${esc(usQ)}" placeholder="name or email"></label> <button class="btn small go">Search</button></form><div id="us-list">Loading…</div><div id="us-pager" class="pager"></div><p id="us-msg" role="status"></p>`;
    (p.querySelector('#us-form') as HTMLFormElement).onsubmit = e => { e.preventDefault(); usQ = (p.querySelector('#us-q') as HTMLInputElement).value.trim(); usOffset = 0; shell(); };
    const r = await api<{ users: { id: number; name: string; email: string; createdAt: number; lastLogin: number; isAdmin: boolean; levelsPublished: number; starts: number; completes: number }[]; total: number }>('GET', `/api/admin/users?q=${encodeURIComponent(usQ)}&limit=${PAGE}&offset=${usOffset}`);
    const list = p.querySelector('#us-list') as HTMLElement;
    if (!r.ok || !r.data) { list.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    list.innerHTML = table(['Player', 'Joined', 'Last sign-in', 'Published', 'Started', 'Completed', ''], r.data.users.map(u => [
      `<b>${esc(u.name)}</b>${u.isAdmin ? ' <span class="role input">admin</span>' : ''}<br><small>${esc(u.email)}</small>`, when(u.createdAt), when(u.lastLogin), String(u.levelsPublished), String(u.starts), String(u.completes),
      u.isAdmin || u.id === account.state.user!.id ? '' : `<button class="btn small" data-deluser="${u.id}" data-name="${esc(u.name)}">Delete</button>`]));
    list.querySelectorAll<HTMLElement>('[data-deluser]').forEach(b => b.onclick = async () => {
      if (!confirm(`Delete ${b.dataset.name} and everything they created? This cannot be undone.`)) return;
      const x = await api('DELETE', `/api/admin/users/${b.dataset.deluser}`);
      if (x.ok) shell(); else (p.querySelector('#us-msg') as HTMLElement).textContent = fail(x);
    });
    pager(p.querySelector('#us-pager') as HTMLElement, usOffset, r.data.total, o => { usOffset = o; shell(); });
  }

  // ------------------------------------------------------------ activity
  const af = { user: '', level: '', event: '', from: '', to: '' };
  let acOffset = 0;
  const acQuery = () => {
    const q = new URLSearchParams();
    if (af.user) q.set('user', af.user); if (af.level) q.set('level', af.level); if (af.event) q.set('event', af.event);
    if (af.from) q.set('from', String(new Date(af.from + 'T00:00:00').getTime())); if (af.to) q.set('to', String(new Date(af.to + 'T23:59:59.999').getTime()));
    return q;
  };
  async function activity(p: HTMLElement) {
    const csv = new URLSearchParams(acQuery()); csv.set('format', 'csv');
    p.innerHTML = `<form class="filters" id="ac-form">
      <label>Player id <input id="ac-user" size="6" value="${esc(af.user)}"></label> <label>Level <input id="ac-level" size="8" placeholder="L3, U12…" value="${esc(af.level)}"></label>
      <label>Event <select id="ac-event">${['', 'start', 'complete'].map(e => `<option value="${e}" ${e === af.event ? 'selected' : ''}>${e || 'any'}</option>`).join('')}</select></label>
      <label>From <input id="ac-from" type="date" value="${esc(af.from)}"></label> <label>To <input id="ac-to" type="date" value="${esc(af.to)}"></label>
      <button class="btn small go">Filter</button> <a class="btn small" href="/api/admin/activity?${esc(csv.toString())}" download>⬇ CSV</a></form>
      <div id="ac-list">Loading…</div><div id="ac-pager" class="pager"></div>`;
    (p.querySelector('#ac-form') as HTMLFormElement).onsubmit = e => {
      e.preventDefault(); const v = (id: string) => (p.querySelector('#' + id) as HTMLInputElement).value.trim();
      Object.assign(af, { user: v('ac-user'), level: v('ac-level'), event: v('ac-event'), from: v('ac-from'), to: v('ac-to') }); acOffset = 0; shell();
    };
    const q = acQuery(); q.set('limit', String(PAGE)); q.set('offset', String(acOffset));
    const r = await api<{ rows: { id: number; userId: number; name: string; email: string; event: string; level: string; stars: number | null; at: number }[]; total: number }>('GET', `/api/admin/activity?${q}`);
    const list = p.querySelector('#ac-list') as HTMLElement;
    if (!r.ok || !r.data) { list.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    list.innerHTML = table(['When', 'Player', 'Event', 'Level', 'Stars'], r.data.rows.map(a => [when(a.at), `${esc(a.name)} <small>#${a.userId}</small>`, esc(a.event), esc(a.level), a.stars === null ? '' : '★'.repeat(a.stars)]));
    pager(p.querySelector('#ac-pager') as HTMLElement, acOffset, r.data.total, o => { acOffset = o; shell(); });
  }

  // ------------------------------------------------------------ audit log
  let lgOffset = 0;
  async function log(p: HTMLElement) {
    loading(p);
    const r = await api<{ entries: { id: number; adminName: string; adminEmail: string; action: string; target: string; detail: string; at: number }[]; total: number }>('GET', `/api/admin/log?limit=${PAGE}&offset=${lgOffset}`);
    if (!r.ok || !r.data) { p.innerHTML = `<span class="warn" role="alert">${fail(r)}</span>`; return; }
    p.innerHTML = table(['When', 'Admin', 'Action', 'Target', 'Detail'], r.data.entries.map(e => [when(e.at), `${esc(e.adminName)}<br><small>${esc(e.adminEmail)}</small>`, esc(e.action), esc(e.target), esc(e.detail)])) + '<div id="lg-pager" class="pager"></div>';
    pager(p.querySelector('#lg-pager') as HTMLElement, lgOffset, r.data.total, o => { lgOffset = o; shell(); });
  }

  account.onChange(view);
  return account.init().then(async () => { dev = !!(await account.call<{ adminDev?: boolean }>('GET', '/api/config')).data?.adminDev; view(); });
}

// Started by admin/index.html (and skipped in tests, which call mountAdmin themselves).
const host = typeof document !== 'undefined' ? document.getElementById('admin-root') : null;
if (host && !import.meta.env?.VITEST) void mountAdmin(host);

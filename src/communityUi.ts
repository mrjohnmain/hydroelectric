// The "Community levels" screen, the rating/review dialog and the publish flow. Signed-in players only.
import type { Community, Summary, Sort, Review } from './community';
import { COMMUNITY_BASE } from './community';
import { specToLevel, cleanSpec, CustomSpec } from './custom';
import type { Level } from './levels';

export interface ModalAction { label: string; cls?: string; fn?: () => void; keep?: boolean }
export interface CommunityHost {
  community: Community;
  screen: HTMLElement;
  play(level: Level): void;
  modal(html: string, actions: ModalAction[]): void;
  closeModal(): void;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const starsText = (n: number) => { const k = Math.max(0, Math.min(5, Math.round(Number(n) || 0))); return '★'.repeat(k) + '☆'.repeat(5 - k); };
const int = (n: unknown) => (Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : 0);
const when = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const SORTS: [Sort, string][] = [['popular', 'Most popular'], ['rating', 'Top rated'], ['new', 'Newest']];

export function mountCommunityUi(h: CommunityHost) {
  let sort: Sort = 'popular';

  const ratingLine = (s: Summary) => s.ratingAvg == null ? 'No ratings yet' : `<span class="rstars" aria-hidden="true">${starsText(s.ratingAvg)}</span> ${Number(s.ratingAvg).toFixed(1)} (${int(s.ratingCount)})`;

  async function show() {
    const root = h.screen;
    root.innerHTML = `<div class="pagehead"><h1>🌍 Community levels</h1></div>
      <div class="cm-bar"><label>Sort by <select id="cm-sort">${SORTS.map(([v, l]) => `<option value="${v}" ${v === sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <span class="cm-note">Made by other players. Play one to the end, then rate it!</span></div>
      <div id="cm-list" class="levelgrid" aria-live="polite"><div class="card" style="grid-column:1/-1">Loading…</div></div>`;
    (root.querySelector('#cm-sort') as HTMLSelectElement).onchange = e => { sort = (e.target as HTMLSelectElement).value as Sort; void show(); };
    const r = await h.community.list(sort);
    const list = root.querySelector('#cm-list') as HTMLElement;
    const bad = !r.ok ? r.error : !Array.isArray(r.data?.levels) ? 'The server sent something unexpected. Please try again.' : '';
    if (bad || !r.ok) { list.innerHTML = `<div class="card warn" style="grid-column:1/-1" role="alert">${esc(bad)}</div>`; return; }
    if (!r.data.levels.length) { list.innerHTML = '<div class="card" style="grid-column:1/-1">No community levels yet. Make one in the level editor and publish it from the level map!</div>'; return; }
    list.innerHTML = r.data.levels.map(l => `<div class="card lvl cm" data-id="${int(l.id)}"><div class="em">🧪</div><h3>${esc(l.title)}</h3>
      <div class="cm-by">by ${esc(l.author)}${l.mine ? ' (you)' : ''}</div>
      <div class="cm-rate">${ratingLine(l)}</div>
      <div class="cm-stats">👥 ${int(l.plays)} played · ✅ ${int(l.completions)} finished</div>
      <div class="row"><button class="btn small go" data-a="play">▶ Play</button><button class="btn small" data-a="info">⭐ Reviews</button></div></div>`).join('');
    list.querySelectorAll<HTMLElement>('.cm').forEach(card => {
      const id = +card.dataset.id!;
      (card.querySelector('[data-a=play]') as HTMLElement).onclick = () => void playById(id);
      (card.querySelector('[data-a=info]') as HTMLElement).onclick = () => void details(id);
    });
  }

  async function playById(id: number) {
    const r = await h.community.get(id);
    if (!r.ok) { h.modal(`<h2>Could not open this level</h2><p>${esc(r.error)}</p>`, [{ label: 'OK' }]); return; }
    const spec = cleanSpec(r.data.spec);   // from the network: check it before it reaches the simulator
    if (!spec) { h.modal('<h2>Could not open this level</h2><p>This level is damaged and cannot be played.</p>', [{ label: 'OK' }]); return; }
    const level = specToLevel({ ...spec, id: COMMUNITY_BASE + id, title: String(r.data.level.title ?? '').slice(0, 40), story: String(r.data.level.story ?? '').slice(0, 2000) });
    level.communityId = id;
    h.play(level);
  }

  async function details(id: number) {
    const r = await h.community.get(id);
    if (!r.ok) { h.modal(`<h2>Could not open this level</h2><p>${esc(r.error)}</p>`, [{ label: 'OK' }]); return; }
    const { level: l } = r.data, reviews = Array.isArray(r.data.reviews) ? r.data.reviews : [];
    const mine = reviews.find(v => v.mine);
    const rev = (v: Review) => `<li><b>${starsText(v.stars)}</b> <small>${esc(v.author)} · ${when(v.at)}</small>${v.review ? `<br>${esc(v.review)}` : ''}</li>`;
    const form = l.mine ? '<p class="cm-note">This is your level, so you can’t rate it.</p>' : `
      <fieldset class="cm-form"><legend>${mine ? 'Your rating' : 'Rate this level'}</legend>
        <div class="cm-pick" role="radiogroup" aria-label="Stars">${[1, 2, 3, 4, 5].map(n => `<label><input type="radio" name="cm-stars" value="${n}" ${(mine?.stars ?? l.myStars) === n ? 'checked' : ''}> ${n}★</label>`).join('')}</div>
        <label class="fld">Review (optional)<textarea id="cm-review" maxlength="500" rows="3" placeholder="What did you like? Keep it kind.">${esc(mine?.review ?? '')}</textarea></label>
      </fieldset>`;
    const note = (m: string, bad = false) => { const el = document.getElementById('cm-msg'); if (el) { el.textContent = m; el.className = bad ? 'warn' : 'hintbox'; el.setAttribute('role', bad ? 'alert' : 'status'); } };
    const actions: ModalAction[] = [{ label: 'Close' }];
    if (!l.mine) {
      actions.unshift({ label: '🚩 Report', keep: true, fn: () => {
        const why = prompt('What is wrong with this level? (an admin will take a look)'); if (!why) return;
        void h.community.report(id, why.slice(0, 200)).then(x => note(x.ok ? 'Thanks. We will take a look.' : x.error, !x.ok));
      } });
      actions.unshift({ label: '💾 Save rating', cls: 'go', keep: true, fn: () => {
        const pick = document.querySelector<HTMLInputElement>('input[name=cm-stars]:checked');
        if (!pick) { note('Choose 1 to 5 stars first.', true); return; }
        const text = (document.getElementById('cm-review') as HTMLTextAreaElement).value.trim();
        void h.community.rate(id, +pick.value, text).then(x => { note(x.ok ? 'Thanks! Your rating was saved.' : x.error, !x.ok); if (x.ok) void refreshBehind(); });
      } });
      if (mine || l.myStars) actions.splice(1, 0, { label: 'Remove my rating', keep: true, fn: () => { void h.community.unrate(id).then(x => { note(x.ok ? 'Your rating was removed.' : x.error, !x.ok); if (x.ok) void refreshBehind(); }); } });
    }
    h.modal(`<h2>${esc(l.title)}</h2><p class="cm-by">by ${esc(l.author)} · ${when(l.createdAt)}</p><p>${esc(l.story)}</p>
      <p>${ratingLine(l)} · 👥 ${int(l.plays)} played · ✅ ${int(l.completions)} finished</p>${form}
      <div id="cm-msg"></div>
      <h3 style="margin-top:12px">Reviews</h3>${reviews.filter(v => v.review).length ? `<ul class="cm-reviews">${reviews.filter(v => v.review).map(rev).join('')}</ul>` : '<p class="cm-note">No written reviews yet.</p>'}`, actions);
  }
  const refreshBehind = async () => { if (h.screen.classList.contains('show')) await show(); };

  /** Publish (or update) a local challenge that has no problems. */
  async function publish(spec: CustomSpec, saved: (id: number | undefined) => void) {
    if (spec.issues?.length) return;
    const update = !!spec.publishedId;
    const r = update ? await h.community.update(spec.publishedId!, spec) : await h.community.publish(spec);
    if (r.ok) { saved(r.data.level.id); h.modal(`<h2>🌍 ${update ? 'Updated' : 'Published'}!</h2><p><b>${esc(spec.title)}</b> is now in <b>Community levels</b>. Other signed-in players can play, rate and review it. Your first name and last initial are shown as the author.</p>`, [{ label: 'Great', cls: 'go' }]); return; }
    if (update && r.status === 404) { saved(undefined); h.modal('<h2>That level was removed</h2><p>It is no longer published, so it needs publishing again.</p>', [{ label: 'OK' }]); return; }
    h.modal(`<h2>Not published</h2><p>${esc(r.error)}</p>${r.issues?.length ? `<ul>${r.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}`, [{ label: 'OK' }]);
  }
  function confirmPublish(spec: CustomSpec, saved: (id: number | undefined) => void) {
    h.modal(`<h2>🌍 ${spec.publishedId ? 'Update' : 'Publish'} “${esc(spec.title)}”?</h2><p>Signed-in players will be able to play, rate and review it${spec.publishedId ? ', with your changes' : ''}. We show your first name and last initial as the author, never your email.</p><p class="cm-note">Don’t put personal details in the title or story.</p>`,
      [{ label: 'Cancel' }, { label: spec.publishedId ? 'Update' : 'Publish', cls: 'go', fn: () => void publish(spec, saved) }]);
  }
  async function unpublish(spec: CustomSpec, saved: (id: number | undefined) => void) {
    const r = await h.community.unpublish(spec.publishedId!);
    if (r.ok || r.status === 404) { saved(undefined); return; }
    h.modal(`<h2>Could not unpublish</h2><p>${esc(r.error)}</p>`, [{ label: 'OK' }]);
  }

  return { show, details, playById, confirmPublish, unpublish };
}

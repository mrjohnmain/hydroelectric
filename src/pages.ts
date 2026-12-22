// Content pages of the website that are built from the game's own data, so the guide can never
// disagree with the game: the parts guide, the big ideas and the level list.
import { PART_ORDER, PARTS } from './parts';
import { PART_DOCS, LESSONS } from './docs';
import { LEVELS } from './levels';
import { renderIcon } from './render';
import { startHero } from './hero';

export const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** One card per part: the water picture, the schematic symbol, and what it really is. */
export function renderGuide(root: HTMLElement) {
  root.innerHTML = `
    <div class="guide-tools">
      <label class="search"><span>🔎 Find a part</span><input id="guide-search" type="search" placeholder="e.g. capacitor, diode, 1 µF…" autocomplete="off"></label>
      <p class="chips" aria-label="Jump to a part">${PART_ORDER.map(t => `<a class="chip" href="#part-${t}">${esc(PARTS[t].name)}</a>`).join('')}</p>
    </div>
    <div class="partgrid">${PART_ORDER.map(t => {
      const d = PART_DOCS[t], def = PARTS[t];
      return `<article class="card part" id="part-${t}" data-text="${esc((def.name + ' ' + def.elec + ' ' + Object.values(d).join(' ')).toLowerCase())}">
        <header><div class="pic" data-icon="${t}"></div>
          <div><h3>${esc(def.name)}</h3><p class="elec">= ${esc(def.elec)}</p></div>
          <svg class="sym" viewBox="0 0 90 40" role="img" aria-label="${esc(def.elec)} schematic symbol">${d.symbol}</svg></header>
        <dl>
          <dt>💧 In the water world</dt><dd>${esc(d.water)}</dd>
          <dt>⚡ In real electronics</dt><dd>${esc(d.elec)}</dd>
          <dt>📏 The rule</dt><dd>${esc(d.rule)}</dd>
          <dt>↔️ Sizes</dt><dd>${esc(d.sizes)}</dd>
          <dt>🏠 Where you’ll find it</dt><dd>${esc(d.real)}</dd>
          <dt>🎉 Fun fact</dt><dd>${esc(d.fun)}</dd>
        </dl></article>`;
    }).join('')}</div><p id="guide-none" class="none" hidden>No part matches that. Try another word.</p>`;
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => el.appendChild(renderIcon(el.dataset.icon!, 0, 150, 90)));
  const input = root.querySelector<HTMLInputElement>('#guide-search')!;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    let shown = 0;
    root.querySelectorAll<HTMLElement>('.part').forEach(c => { const ok = !q || c.dataset.text!.includes(q); c.hidden = !ok; if (ok) shown++; });
    root.querySelector<HTMLElement>('#guide-none')!.hidden = shown > 0;
  });
}

export function renderLessons(root: HTMLElement) {
  root.innerHTML = LESSONS.map(l => `<div class="card lesson"><h3>${l.emoji} ${esc(l.title)}</h3><p>${esc(l.text)}</p></div>`).join('');
}

/** Every level in config/levels.json, with the parts each one introduces as clickable icons. */
export function renderLevelList(root: HTMLElement) {
  root.innerHTML = `<ol class="levels">${LEVELS.map(l => `<li><div class="lnum"><span class="n">${l.id}</span><span class="em" aria-hidden="true">${l.emoji}</span></div>
    <div class="lbody"><b>${esc(l.title)}</b>
    ${l.newParts.length ? `<ul class="levelparts" aria-label="Parts introduced in this level">${l.newParts.map(p => `<li><button type="button" class="partbtn" data-part="${p}" title="${esc(PARTS[p].name)} (${esc(PARTS[p].elec)}): click for details" aria-label="${esc(PARTS[p].name)}, ${esc(PARTS[p].elec)}. Show details"></button></li>`).join('')}</ul>` : ''}
    <p>${esc(l.story.split(/(?<=[.!?])\s/)[0])}</p></div></li>`).join('')}</ol>`;
  root.querySelectorAll<HTMLElement>('.partbtn').forEach(b => {
    b.appendChild(renderIcon(b.dataset.part!, 0, 64, 40));
    b.onclick = () => openPartModal(b.dataset.part!, b);
  });
}

/** A dialog with everything the parts guide says about one part. */
export function openPartModal(type: string, opener?: HTMLElement, doc: Document = document) {
  const def = PARTS[type], d = PART_DOCS[type];
  if (!def || !d) return;   // not a known part: nothing to show
  doc.querySelector('.sitemodal-bg')?.remove();
  const bg = doc.createElement('div'); bg.className = 'sitemodal-bg';
  bg.innerHTML = `<div class="sitemodal card" role="dialog" aria-modal="true" aria-labelledby="pm-title">
    <div class="pm-head"><div class="pm-pic"></div><div><h2 id="pm-title">${esc(def.name)}</h2><p class="elec">= ${esc(def.elec)}</p></div>
      <svg class="sym" viewBox="0 0 90 40" role="img" aria-label="${esc(def.elec)} schematic symbol">${d.symbol}</svg></div>
    <dl><dt>💧 In the water world</dt><dd>${esc(d.water)}</dd><dt>⚡ In real electronics</dt><dd>${esc(d.elec)}</dd><dt>📏 The rule</dt><dd>${esc(d.rule)}</dd>
      <dt>↔️ Sizes</dt><dd>${esc(d.sizes)}</dd><dt>🏠 Where you’ll find it</dt><dd>${esc(d.real)}</dd><dt>🎉 Fun fact</dt><dd>${esc(d.fun)}</dd></dl>
    <div class="actions"><button type="button" class="btn go" data-close>Close</button></div></div>`;
  bg.querySelector('.pm-pic')!.appendChild(renderIcon(type, 0, 120, 72));
  const close = () => { bg.remove(); doc.removeEventListener('keydown', onKey, true); opener?.focus(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'Tab') { const x = bg.querySelector<HTMLElement>('[data-close]')!; e.preventDefault(); x.focus(); }   // the only control
  };
  bg.addEventListener('click', e => { if (e.target === bg) close(); });
  (bg.querySelector('[data-close]') as HTMLElement).onclick = close;
  doc.addEventListener('keydown', onKey, true);
  doc.body.appendChild(bg);
  (bg.querySelector('[data-close]') as HTMLElement).focus();
}

/** Safety net: if a page was served without the build step, fill in any "%LEVEL_COUNT%" left in the visible text. */
export function fillLevelCount(doc: Document = document) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue!.includes('%LEVEL_COUNT%')) n.nodeValue = n.nodeValue!.replaceAll('%LEVEL_COUNT%', String(LEVELS.length));
  doc.title = doc.title.replaceAll('%LEVEL_COUNT%', String(LEVELS.length));
}

/** Wire up whichever of the dynamic regions the current page has. */
export function initPage(doc: Document = document) {
  fillLevelCount(doc);
  const g = doc.getElementById('guide-root'); if (g) renderGuide(g);
  const l = doc.getElementById('lessons-root'); if (l) renderLessons(l);
  const v = doc.getElementById('levels-root'); if (v) renderLevelList(v);
  const h = doc.getElementById('hero-canvas') as HTMLCanvasElement | null;
  if (h) startHero(h);
}

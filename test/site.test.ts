import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { heroBoard, startHero } from '../src/hero';
import { fillLevelCount, esc, renderGuide, renderLessons, renderLevelList, openPartModal, initPage } from '../src/pages';
import { PART_ORDER, PARTS } from '../src/parts';
import { LEVELS } from '../src/levels';
import { LESSONS, PART_DOCS } from '../src/docs';
import { Circuit } from '../src/circuit';

const root = (p: string) => resolve(__dirname, '..', p);
const page = (p: string) => readFileSync(root(p), 'utf8');

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

describe('hero animation', () => {
  it('is a genuine working circuit: pump, tap, lamp in a loop', () => {
    const b = heroBoard(), c = new Circuit(b);
    b.parts[1].on = true; c.advance(1);
    expect(c.rt.get('lamp')!.b).toBeGreaterThan(0.5);
    b.parts[1].on = false; c.advance(1);
    expect(c.rt.get('lamp')!.b).toBeLessThan(0.1);
  });
  const mkCanvas = (w = 640) => { const c = document.createElement('canvas'); Object.defineProperty(c, 'clientWidth', { value: w, configurable: true }); return c; };
  it('animates, opening and shutting the tap, sizing the canvas to its width, until stopped', () => {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { queue.push(f); return queue.length; });
    const cancel = vi.fn(); vi.stubGlobal('cancelAnimationFrame', cancel);
    const taps: (boolean | undefined)[] = [];
    const adv = Circuit.prototype.advance;
    vi.spyOn(Circuit.prototype, 'advance').mockImplementation(function (this: Circuit, s: number) { taps.push(this.parts[1].on); return adv.call(this, s); });
    const cv = mkCanvas(800);
    const stop = startHero(cv);
    expect(queue.length).toBe(1);
    let t = 0;
    for (let k = 0; k < 400; k++) { const f = queue.shift()!; t += 50; f(t); }
    expect(taps.includes(true) && taps.includes(false)).toBe(true);       // the tap really opens and shuts
    expect(taps[1]).toBe(false);                                            // it starts shut
    expect(cv.width).toBe(800); expect(cv.height).toBe(Math.round(800 * 6.5 / 16));
    expect(queue.length).toBe(1);
    stop();
    expect(cancel).toHaveBeenCalled();
    queue.shift()!(t + 50);                              // a frame already in flight does nothing once stopped
    expect(queue.length).toBe(0);
  });
  it('copes with a canvas that has no width yet', () => {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { queue.push(f); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const cv = document.createElement('canvas');
    const stop = startHero(cv);
    queue.shift()!(0);
    expect(cv.width).toBe(640);
    stop();
  });
  it('draws a single still frame (tap open) when the visitor prefers reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} })) as never);
    const raf = vi.fn(); vi.stubGlobal('requestAnimationFrame', raf);
    const cv = mkCanvas(500);
    const stop = startHero(cv);
    expect(raf).not.toHaveBeenCalled();
    expect(cv.width).toBe(500);
    expect(() => stop()).not.toThrow();
  });
});

describe('parts guide', () => {
  it('escapes HTML', () => { expect(esc('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;'); });
  it('has a card, picture and symbol for every part, and chips that link to them', () => {
    const el = document.createElement('div'); document.body.append(el);
    renderGuide(el);
    expect(el.querySelectorAll('.part').length).toBe(PART_ORDER.length);
    expect(el.querySelectorAll('.chip').length).toBe(PART_ORDER.length);
    for (const t of PART_ORDER) {
      const card = el.querySelector(`#part-${t}`)!;
      expect(card.textContent).toContain(PARTS[t].name);
      expect(card.querySelector('canvas')).not.toBeNull();
      expect(card.querySelector('svg.sym')).not.toBeNull();
      expect(el.querySelector(`a.chip[href="#part-${t}"]`)).not.toBeNull();
    }
  });
  it('filters cards by what you type and says so when nothing matches', () => {
    const el = document.createElement('div'); document.body.append(el); renderGuide(el);
    const input = el.querySelector<HTMLInputElement>('#guide-search')!, none = el.querySelector<HTMLElement>('#guide-none')!;
    const visible = () => [...el.querySelectorAll<HTMLElement>('.part')].filter(c => !c.hidden).map(c => c.id);
    input.value = 'Capacitor'; input.dispatchEvent(new Event('input'));
    expect(visible()).toContain('part-capacitor'); expect(visible().length).toBeLessThan(PART_ORDER.length); expect(none.hidden).toBe(true);
    input.value = 'zzzz nothing'; input.dispatchEvent(new Event('input'));
    expect(visible()).toEqual([]); expect(none.hidden).toBe(false);
    input.value = '  '; input.dispatchEvent(new Event('input'));
    expect(visible().length).toBe(PART_ORDER.length); expect(none.hidden).toBe(true);
  });
  it('lists the big ideas and every level with its new parts', () => {
    const a = document.createElement('div'); renderLessons(a);
    expect(a.querySelectorAll('.lesson').length).toBe(LESSONS.length);
    const b = document.createElement('div'); renderLevelList(b);
    expect(b.querySelectorAll('ol.levels > li').length).toBe(LEVELS.length);
    expect(b.textContent).toContain('Tap Tap'); expect(b.textContent).not.toContain('new:');
    // the level number has its icon directly beneath it, and new parts are clickable icons under the title
    const first = b.querySelector('ol.levels > li')!; expect([...first.querySelector('.lnum')!.children].map(c => c.className)).toEqual(['n', 'em']);
    const taps = [...b.querySelectorAll<HTMLElement>('.partbtn')].filter(x => x.dataset.part === 'switch'); expect(taps.length).toBeGreaterThan(0);
    expect(taps[0].querySelector('canvas')).toBeTruthy(); expect(taps[0].getAttribute('aria-label')).toContain('Show details');
    expect(b.querySelector('.lbody p')!.textContent).not.toMatch(/\.\s+\S/);   // only the first sentence
    expect(b.querySelectorAll('.partbtn').length).toBe(LEVELS.reduce((n, l) => n + l.newParts.length, 0));
  });
  it('clicking a part icon opens an accessible dialog with its information', () => {
    const b = document.createElement('div'); document.body.append(b); renderLevelList(b);
    const btn = b.querySelector<HTMLButtonElement>('.partbtn[data-part=switch]')!; btn.focus(); btn.click();
    const dlg = document.querySelector('.sitemodal')!; expect(dlg.getAttribute('role')).toBe('dialog'); expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.querySelector('h2')!.textContent).toBe('Tap'); expect(dlg.textContent).toContain('In the water world'); expect(dlg.textContent).toContain(PART_DOCS.switch.rule);
    expect(document.activeElement!.hasAttribute('data-close')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); expect(document.activeElement!.hasAttribute('data-close')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.sitemodal')).toBeNull(); expect(document.activeElement).toBe(btn);
    btn.click(); (document.querySelector('.sitemodal-bg') as HTMLElement).click(); expect(document.querySelector('.sitemodal')).toBeNull();   // click outside closes
    btn.click(); (document.querySelector('.sitemodal') as HTMLElement).click(); expect(document.querySelector('.sitemodal')).not.toBeNull();  // click inside does not
    (document.querySelector('[data-close]') as HTMLElement).click(); expect(document.querySelector('.sitemodal')).toBeNull();
    openPartModal('lamp'); openPartModal('led'); expect(document.querySelectorAll('.sitemodal').length).toBe(1);   // only one at a time
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); b.remove();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  });
});

describe('level count safety net', () => {
  it('replaces a leftover placeholder in visible text and the title, and leaves other text alone', () => {
    document.title = 'Play %LEVEL_COUNT% puzzles';
    document.body.innerHTML = '<p>The %LEVEL_COUNT% levels, all %LEVEL_COUNT% of them</p><p>Nothing here</p>';
    fillLevelCount();
    expect(document.body.textContent).toBe(`The ${LEVELS.length} levels, all ${LEVELS.length} of themNothing here`); expect(document.title).toBe(`Play ${LEVELS.length} puzzles`);
  });
});

describe('initPage', () => {
  it('builds whichever regions the page has, and nothing on pages without any', () => {
    document.body.innerHTML = '<p>plain</p>';
    expect(() => initPage()).not.toThrow();
    document.body.innerHTML = '<div id="guide-root"></div><div id="lessons-root"></div><div id="levels-root"></div><canvas id="hero-canvas"></canvas>';
    vi.stubGlobal('requestAnimationFrame', () => 1);
    initPage();
    expect(document.querySelectorAll('.part').length).toBe(PART_ORDER.length);
    expect(document.querySelectorAll('.lesson').length).toBe(LESSONS.length);
    expect(document.querySelectorAll('ol.levels > li').length).toBe(LEVELS.length);
  });
  it('the site entry script runs initPage', async () => {
    document.body.innerHTML = '<div id="lessons-root"></div>';
    await import('../src/site');
    expect(document.querySelectorAll('.lesson').length).toBe(LESSONS.length);
  });
});

describe('the built website', () => {
  const pages = ['index.html', 'play/index.html', 'guide/index.html', 'science/index.html', 'about/index.html'];
  it('has every page, plus a 404, manifest, icon and service worker', () => {
    for (const p of [...pages, 'public/404.html', 'public/manifest.webmanifest', 'public/icon.svg', 'public/sw.js', 'vite.config.ts']) expect(existsSync(root(p)), p).toBe(true);
  });
  it('every page has a title, description and a main landmark (apart from the game shell)', () => {
    for (const p of pages) {
      const h = page(p);
      expect(h, p).toMatch(/<title>[^<]{10,}<\/title>/);
      expect(h, p).toMatch(/<meta name="description" content="[^"]{30,}"/);
      expect(h, p).toContain('<html lang="en">');
    }
    for (const p of pages.filter(p => p !== 'play/index.html')) expect(page(p), p).toContain('<main id="main"');
  });
  it('every page links to the others from the header, and the header marks the current page', () => {
    const site = pages.filter(p => p !== 'play/index.html');
    for (const p of site) {
      const h = page(p), pre = p === 'index.html' ? '' : '../';
      for (const dest of ['play/', 'guide/', 'science/', 'about/']) expect(h, `${p} → ${dest}`).toContain(`href="${pre}${dest}"`);
    }
    expect(page('guide/index.html')).toMatch(/href="\.\.\/guide\/" aria-current="page"/);
    expect(page('science/index.html')).toMatch(/href="\.\.\/science\/" aria-current="page"/);
    expect(page('about/index.html')).toMatch(/href="\.\.\/about\/" aria-current="page"/);
  });
  it('every relative link and anchor in the site points at something real', () => {
    const ids = (h: string) => new Set([...h.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
    const dirs: Record<string, string> = { 'index.html': '', 'guide/index.html': 'guide/', 'science/index.html': 'science/', 'about/index.html': 'about/' };
    for (const [p, dir] of Object.entries(dirs)) {
      const h = page(p);
      for (const m of h.matchAll(/href="([^"#:]*)(#[^"]*)?"/g)) {
        const [, path, hash] = m;
        if (!path && hash) { if (p !== 'guide/index.html') expect(ids(h).has(hash.slice(1)), `${p} ${hash}`).toBe(true); continue; }
        if (!path || /^https?:/.test(path)) continue;
        const target = path.startsWith('/') ? root(path.slice(1)) : resolve(root(dir), path);
        const file = /\.[a-z]+$/.test(path) ? target : resolve(target, 'index.html');
        const rel = file.startsWith(root('')) ? file : '';
        const ok = existsSync(rel) || existsSync(resolve(root('public'), path.replace(/^(\.\.\/)+/, '')));
        expect(ok, `${p} → ${path}`).toBe(true);
        if (hash && existsSync(rel) && rel.endsWith('.html') && !/guide\/index/.test(rel)) expect(ids(readFileSync(rel, 'utf8')).has(hash.slice(1)), `${p} → ${path}${hash}`).toBe(true);
      }
    }
  });
  it('the game page offers a way back to the website', () => {
    expect(page('play/index.html')).toContain('id="nav-site"');
  });
  it('the guide has rendering hooks and the about page has the dynamic level list', () => {
    expect(page('guide/index.html')).toContain('id="guide-root"');
    expect(page('guide/index.html')).toContain('id="lessons-root"');
    expect(page('about/index.html')).toContain('id="levels-root"');
    expect(page('index.html')).toContain('id="hero-canvas"');
  });
  it('level numbers quoted on the science and about pages match the levels', () => {
    const t = (n: number) => LEVELS.find(l => l.id === n)!.title.toLowerCase();
    const s = page('science/index.html');
    expect(s).toMatch(/LED is protected \(level 8\)/); expect(t(8)).toMatch(/glow/);
    expect(s).toMatch(/\(level 19: 100/); expect(t(19)).toMatch(/timer/);
    expect(s).toMatch(/spark[^<]*level 13/); expect(t(13)).toMatch(/wheel/);
    expect(s).toMatch(/The final level combines/); expect(LEVELS.at(-1)!.title.toLowerCase()).toMatch(/power supply/);
    expect(s).toMatch(/level 3/); expect(t(3)).toMatch(/pressure/);
    expect(s).toMatch(/levels 6 and 16/); expect(t(6)).toMatch(/share/); expect(t(16)).toMatch(/dusk/);
    expect(s).toMatch(/\(level 5\)/); expect(t(5)).toMatch(/side by side/);
    expect(s).toMatch(/\(level 20\)/); expect(t(20)).toMatch(/relief/);
  });
  it('the science page says what a resistor does without the old misconception', () => {
    const s = page('science/index.html');
    expect(s).toMatch(/restricts the current/);
    expect(s).not.toMatch(/using up/);
  });
  it('privacy statements on the about page match reality: no page makes a request to another site', () => {
    const a = page('about/index.html');
    expect(a).not.toContain('Google Fonts');
    expect(a).toMatch(/If you do not sign in: none/); expect(a).toMatch(/Delete my account and data/); expect(a).toMatch(/activity log/); expect(a).toMatch(/first name and last initial/); expect(a).toMatch(/only when you open the sign-in window/);
    expect(a).not.toMatch(/There are no accounts/);
    for (const p of ['index.html', 'guide/index.html', 'science/index.html', 'about/index.html', 'play/index.html']) {
      const external = [...page(p).matchAll(/(?:href|src)="(https?:\/\/[^"]+)"/g)].map(m => new URL(m[1]).host);
      expect(external, p).toEqual([]);
    }
  });
  it('the accessibility section describes the keyboard and screen-reader controls', () => {
    const a = page('about/index.html');
    expect(a).toContain('Keyboard &amp; screen-reader controls'); expect(a).not.toMatch(/not yet usable with a screen reader/);
    expect(page('play/index.html')).toMatch(/<details id="a11y"/);
  });
});

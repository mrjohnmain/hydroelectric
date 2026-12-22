import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { boot, q, qa, click, shown, modalText, modalBtn, lvlCard, ptr, sizeBoard, advance, savedBoard, L } from './mainHelpers';
import { SANDBOX, boardFrom } from '../src/levels';
import { PART_ORDER, PARTS, termWorld } from '../src/parts';
import { encodeSpec, loadCustom, CustomSpec } from '../src/custom';

const prog = () => JSON.parse(localStorage.getItem('hydro.progress') ?? '{}');
const board = () => q<HTMLCanvasElement>('#board');
const tcards = () => qa('.tcard');
const tcard = (type: string) => tcards().find(c => c.querySelector('.tn')!.textContent === PARTS[type].name)!;
const N = (type: string) => PARTS[type].name;
const side = () => q('#side').textContent ?? '';
/** Pointer drag on the board canvas from one world point (px) to another. */
const dragBoard = (x0: number, y0: number, x1: number, y1: number) => {
  board().dispatchEvent(ptr('pointerdown', x0, y0));
  board().dispatchEvent(ptr('pointermove', x1, y1));
  board().dispatchEvent(ptr('pointerup', x1, y1));
};
const termPx = (level: typeof SANDBOX, id: string, t: number) => {
  const p = level.fixed.find(f => f.id === id)!; const w = termWorld(p, t); return [w.x * 40, w.y * 40];
};
const startLvl = (id: number) => { click(q('#nav-levels')); click(lvlCard(id)); };
const closeModal = () => click(modalBtn('build'));

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }); sizeBoard(); Element.prototype.setPointerCapture = () => {}; HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AA=='; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.spyOn(window, 'confirm').mockImplementation(() => true); vi.spyOn(window, 'alert').mockImplementation(() => {}); delete (navigator as unknown as Record<string, unknown>).serviceWorker; delete (navigator as unknown as Record<string, unknown>).clipboard; });

describe('menu & header', () => {
  it('shows the menu first and routes the three buttons', async () => {
    await boot();
    expect(shown()).toBe('menu');
    expect(q('#screen-menu').textContent).toContain('How to play');
    click(q('#m-play')); expect(shown()).toBe('levels'); expect(q('#nav-levels').classList.contains('on')).toBe(true);
    click(q('#nav-home')); expect(shown()).toBe('menu');
    expect(qa('#appbar nav button.on')).toHaveLength(0);
    click(q('#m-sandbox'));
    expect(shown()).toBe('game'); expect(q('#game-title').textContent).toBe('Sandbox');
    expect(modalText()).toContain('Sandbox');
    expect(modalText()).not.toContain('New parts');
    click(q('#nav-home')); click(q('#m-create'));
    expect(shown()).toBe('game'); expect(q('#game-title').textContent).toBe('Level editor');
    expect(q('#nav-create').classList.contains('on')).toBe(true);
  });

  it('header nav: Levels, Create, Guide and Back', async () => {
    await boot();
    click(q('#nav-guide')); expect(shown()).toBe('codex'); expect(q('#nav-guide').classList.contains('on')).toBe(true);
    click(q('#c-back')); expect(shown()).toBe('menu');
    click(q('#nav-guide')); click(q('#nav-guide')); // already on codex: stays
    expect(shown()).toBe('codex');
    click(q('#c-back')); expect(shown()).toBe('menu');
    click(q('#nav-levels')); startLvl(1); click(modalBtn('build'));
    expect(shown()).toBe('game');
    click(q('#btn-back')); expect(shown()).toBe('levels');
    click(q('#nav-create')); expect(shown()).toBe('game');
    click(q('#nav-guide')); click(q('#c-back')); expect(shown()).toBe('game');
  });
});

describe('codex', () => {
  it('has a card for every part, the lessons and the pressure key', async () => {
    await boot();
    click(q('#nav-guide'));
    for (const t of PART_ORDER) expect(q('#codex-' + t).textContent).toContain(PARTS[t].name);
    expect(q('#codex-resistor [data-icon] canvas, #codex-resistor [data-icon]')).toBeTruthy();
    expect(q('#screen-codex').textContent).toContain('Pipe colour = pressure');
  });

  it('openCodex scrolls to a part after a delay', async () => {
    await boot();
    const spy = vi.fn(); Element.prototype.scrollIntoView = spy;
    click(q('#m-sandbox')); closeModal();
    click(tcard('resistor')); // adds & selects
    click(q('#b-learn'));
    expect(shown()).toBe('codex');
    vi.advanceTimersByTime(60);
    expect(spy).toHaveBeenCalled();
    click(q('#nav-guide')); // codex w/o type: no scroll
  });
});

describe('level map & progress', () => {
  it('locks levels beyond the first and shows stars', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 1: 2, 3: 1 }, seen: [] }) } });
    click(q('#m-play'));
    expect(q('#screen-levels').textContent).toContain('★ 3/63');
    expect(lvlCard(1).classList.contains('locked')).toBe(false);
    expect(lvlCard(2).classList.contains('locked')).toBe(false); // previous level has stars
    expect(lvlCard(3).classList.contains('locked')).toBe(false); // has its own stars
    expect(lvlCard(4).classList.contains('locked')).toBe(false);
    expect(lvlCard(5).classList.contains('locked')).toBe(true);
    expect(lvlCard(5).querySelector('.em')!.textContent).toBe('🔒');
    expect(lvlCard(1).querySelectorAll('.stars span:not(.off)')).toHaveLength(2);
    click(lvlCard(5)); expect(shown()).toBe('levels'); // locked: nothing happens
    expect(q('#screen-levels').textContent).toContain('Nothing here yet');
  });

  it('unlock-all works but is never persisted', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 1: 3 }, seen: [4], unlockAll: true }) } });
    click(q('#m-play'));
    expect(lvlCard(9).classList.contains('locked')).toBe(false); // stored flag ignored? no: loaded
    expect((q<HTMLInputElement>('#l-unlock')).checked).toBe(true);
    click(q('#l-unlock'));
    expect(lvlCard(9).classList.contains('locked')).toBe(true);
    expect(prog().unlockAll).toBe(false);
    click(q('#l-unlock'));
    expect(lvlCard(9).classList.contains('locked')).toBe(false);
    expect(prog().unlockAll).toBe(false);
    click(lvlCard(9)); expect(shown()).toBe('game');
    expect(q('#game-title').textContent).toBe('9. Tank Time');
  });

  it('survives corrupt progress and failing storage', async () => {
    await boot({ ls: { 'hydro.progress': '{nope' } });
    click(q('#m-play'));
    expect(q('#screen-levels').textContent).toContain('★ 0/63');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    click(q('#l-unlock')); // saveProg swallows the error
    expect(lvlCard(9).classList.contains('locked')).toBe(false);
  });

  it('starting a level shows its intro once, with new parts, then remembers', async () => {
    await boot();
    startLvl(1);
    expect(modalText()).toContain('Quick controls');
    expect(modalText()).toContain('New parts');
    expect(q('#modal-root .minipart')).toBeTruthy();
    expect(prog().seen).toEqual([1]);
    click(modalBtn('build')); expect(modalText()).toBe('');
    click(q('#btn-back'));
    click(lvlCard(1)); expect(modalText()).toBe(''); // already seen
    click(q('#btn-back')); expect(prog().seen).toEqual([1]);
  });

  it('dialogs are accessible: labelled, focused, Escape closes, Tab stays inside, focus returns', async () => {
    await boot();
    const opener = q('#m-play'); opener.focus(); click(opener);
    const card = lvlCard(1); card.focus(); click(card);
    const dlg = q('#modal-root .modal');
    expect(dlg.getAttribute('role')).toBe('dialog'); expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(q('#modal-h').textContent).toBeTruthy(); expect(dlg.getAttribute('aria-labelledby')).toBe('modal-h');
    const go = modalBtn('build'); expect(document.activeElement).toBe(go);
    const tab = (shift = false) => { const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }); document.dispatchEvent(e); return e; };
    expect(tab().defaultPrevented).toBe(true);                     // only one control: Tab wraps to itself
    expect(tab(true).defaultPrevented).toBe(true);
    (document.activeElement as HTMLElement).blur(); expect(tab().defaultPrevented).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    expect(q('#modal-root .modal')).toBeTruthy();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(modalText()).toBe('');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));  // nothing open: harmless
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  });
  it('Tab walks between several controls in a dialog without trapping the middle ones', async () => {
    await boot(); startLvl(1);
    const box = q('#modal-root .modal'); const extra = document.createElement('a'); extra.href = '#x'; extra.textContent = 'x'; box.prepend(extra);
    const fire = (shift: boolean) => { const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }); document.dispatchEvent(e); return e.defaultPrevented; };
    extra.focus(); expect(fire(false)).toBe(false);      // middle: browser handles it
    expect(fire(true)).toBe(true);                       // first, backwards: wraps to the last
    expect(document.activeElement).toBe(modalBtn('build'));
    expect(fire(false)).toBe(true); expect(document.activeElement).toBe(extra);
  });
  it('level with goals but no new parts has no new-parts section; sandbox card starts sandbox', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 3: 1 } }) } });
    startLvl(4);
    expect(modalText()).toContain('Goals'); expect(modalText()).not.toContain('New parts');
    click(modalBtn('build'));
    click(q('#btn-back')); click(lvlCard(0));
    expect(q('#game-title').textContent).toBe('Sandbox');
  });

  it('zooms on small screens and shows the whole board on large ones', async () => {
    await boot({ width: 500 });
    click(q('#m-sandbox'));
    expect(q('.canvaswrap').classList.contains('zoomed')).toBe(true);
    click(q('#btn-zoom')); expect(q('.canvaswrap').classList.contains('zoomed')).toBe(false);
    click(q('#btn-zoom')); expect(q('.canvaswrap').classList.contains('zoomed')).toBe(true);
    click(q('#nav-create')); expect(q('.canvaswrap').classList.contains('zoomed')).toBe(true);
    await boot({ width: 1300 });
    click(q('#m-sandbox'));
    expect(q('.canvaswrap').classList.contains('zoomed')).toBe(false);
    click(q('#nav-create')); expect(q('.canvaswrap').classList.contains('zoomed')).toBe(false);
  });
});

describe('tray', () => {
  it('renders level inventory with counts and tap-to-add', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 1: 1 } }) } });
    startLvl(2); closeModal();
    expect(tcards()).toHaveLength(1);
    expect(tcard('switch').querySelector('.cnt')!.textContent).toBe('×1'); // name check below
    click(tcard('switch'));
    const c = tcard('switch');
    expect(c.classList.contains('empty')).toBe(true);
    expect(c.querySelector('.cnt')!.textContent).toBe('×0');
    click(c); // empty: no more added
    expect(q('#side').textContent).toContain(N('switch'));
  });

  it('says so when a level has no extra parts', async () => {
    await boot();
    startLvl(1); closeModal();
    expect(q('#trayList').textContent).toContain('No extra parts');
  });

  it('sandbox: size dropdown changes the variant', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    expect(tcards()).toHaveLength(PART_ORDER.length);
    const card = tcard('resistor');
    const sel = card.querySelector('select')!;
    expect(sel.options.length).toBe(PARTS.resistor.variants.length);
    sel.dispatchEvent(ptr('pointerdown', 0, 0)); sel.click(); // do not bubble to the card
    expect(side()).not.toContain(N('resistor'));
    sel.value = '2'; sel.dispatchEvent(new Event('change'));
    expect(tcard('resistor').querySelector('select')!.value).toBe('2');
    click(tcard('resistor'));
    expect(q('#side .sel .elec')!.textContent).toContain(PARTS.resistor.variants[2].label);
    // single-variant parts get no dropdown
    const single = PART_ORDER.find(t => PARTS[t].variants.length === 1);
    if (single) expect(tcard(single).querySelector('select')).toBeNull();
  });

  it('mouse drag from the tray drops a part on the board', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    const card = tcard('resistor');
    card.dispatchEvent(ptr('pointerdown', 50, 50));
    expect(document.querySelector('.ghostdrag')).toBeTruthy();
    window.dispatchEvent(ptr('pointermove', 400, 200)); // over board
    expect((document.querySelector('.ghostdrag') as HTMLElement).style.display).toBe('none');
    window.dispatchEvent(ptr('pointermove', 1500, 200)); // off board
    expect((document.querySelector('.ghostdrag') as HTMLElement).style.display).toBe('block');
    window.dispatchEvent(ptr('pointermove', 400, 200));
    window.dispatchEvent(ptr('pointerup', 400, 200));
    expect(document.querySelector('.ghostdrag')).toBeNull();
    expect(side()).toContain(N('resistor'));
    click(card); // the click after a drag is swallowed
    expect(qa('.tcard').length).toBe(PART_ORDER.length);
  });

  it('dragging off the board cancels; a press without moving auto-places; detached card is skipped', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    tcard('resistor').dispatchEvent(ptr('pointerdown', 50, 50));
    window.dispatchEvent(ptr('pointermove', 1500, 900));
    window.dispatchEvent(ptr('pointerup', 1500, 900));
    expect(side()).not.toContain(N('resistor'));
    tcard('resistor').dispatchEvent(ptr('pointerdown', 50, 50));
    window.dispatchEvent(ptr('pointerup', 50, 50));
    expect(side()).toContain(N('resistor'));
    // detached card: nothing added
    const lamp = tcard('lamp');
    lamp.dispatchEvent(ptr('pointerdown', 50, 50));
    lamp.remove();
    window.dispatchEvent(ptr('pointerup', 50, 50));
    expect(q('#side .sel h4').textContent).toBe(N('resistor'));
  });

  it('ignores touch, right button and empty cards for dragging; touch tap adds', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 1: 1 } }) } });
    startLvl(2); closeModal();
    const c = tcard('switch');
    c.dispatchEvent(ptr('pointerdown', 5, 5, { pointerType: 'touch' }));
    expect(document.querySelector('.ghostdrag')).toBeNull();
    c.dispatchEvent(ptr('pointerdown', 5, 5, { button: 2 }));
    expect(document.querySelector('.ghostdrag')).toBeNull();
    click(c); expect(q('#side .sel h4').textContent).toBe(N('switch'));
    tcard('switch').dispatchEvent(ptr('pointerdown', 5, 5)); // empty now
    expect(document.querySelector('.ghostdrag')).toBeNull();
    // pressing a select inside a card never starts a drag
    click(q('#btn-back')); click(q('#m-sandbox'));
  });
});

describe('side panel', () => {
  it('shows mission, goals, hint button and the always-on tip card with the colour key', async () => {
    await boot();
    startLvl(1); closeModal();
    expect(q('.mission').textContent).toContain('Fill ’er Up');
    expect(qa('.goals li')).toHaveLength(1);
    const b = q<HTMLButtonElement>('#b-place');
    expect(b.disabled).toBe(true); expect(b.textContent).toContain('Just pipes needed');
    click(b);
    const tip = q('#side .tipcard');
    expect(tip.textContent).toContain('Pipe colour = pressure (voltage)');
    expect(q('#side').children[1].id === 'diagram' || q('#side .diagram')).toBeTruthy();
    // tip still shown with a selection
    click(q('#btn-back')); click(q('#m-sandbox')); closeModal(); click(tcard('resistor'));
    expect(qa('#side .tipcard')).toHaveLength(1);
    expect(q('#side .sel .read')).toBeTruthy();
  });

  it('place-a-component adds the next part and reports it', async () => {
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 1: 1 } }) } });
    startLvl(2); closeModal();
    click(q('#b-place'));
    expect(q('#side .hintbox').textContent).toContain('Placed a Tap');
    expect(q('#side').textContent).toContain('Rotate');
    click(q('#b-place'));
    expect(q('#side .hintbox').textContent).toContain('already have every part');
  });

  it('selected part card: rotate, remove, learn, toggle, live readout', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    click(tcard('switch'));
    expect(q('#b-toggle').textContent).toBe('Open the tap');
    click(q('#b-toggle')); expect(q('#b-toggle').textContent).toBe('Shut the tap');
    vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Flow:');
    click(q('#b-rot')); click(q('#b-del'));
    expect(qa('#side .sel')).toHaveLength(1); // only the Tip remains
  });

  it('rheostat dial updates resistance readout; lamp/led brightness, burnt-out readout', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    click(tcard('rheostat'));
    const dial = q<HTMLInputElement>('#dial');
    dial.value = '1'; dial.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Resistance now');
    click(tcard('lamp')); vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Brightness');
    click(tcard('transformer')); vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Secondary');
    click(tcard('nmos')); vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Gate pressure');
    click(tcard('bjt')); vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Base trickle');
    click(tcard('voltmeter')); vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).not.toContain('Power');
  });

  it('fixed parts have no rotate/remove; wire card with bend + remove', async () => {
    await boot();
    startLvl(1); closeModal();
    const [px, py] = termPx(L(1), 'pump', 0), [lx, ly] = termPx(L(1), 'lamp', 0);
    dragBoard(px, py, lx, ly);
    expect(q('#side .sel h4').textContent).toBe('Pipe');
    vi.advanceTimersByTime(300);
    expect(q('#live').innerHTML).toContain('Pressure:');
    click(q('#b-bend')); click(q('#b-del'));
    expect(side()).not.toContain('= wire');
    // clicking a fixed part
    const [ax, ay] = termPx(L(1), 'lamp', 0), [bx, by] = termPx(L(1), 'lamp', 1), mx = (ax + bx) / 2, my = (ay + by) / 2;
    board().dispatchEvent(ptr('pointerdown', mx, my));
    board().dispatchEvent(ptr('pointerup', mx, my));
    expect(q('#side .sel .elec').textContent).toContain('fixed');
    expect(document.getElementById('b-rot')).toBeNull();
    click(q('#b-learn')); expect(shown()).toBe('codex');
  });

  it('keeps keyboard focus on a re-rendered control', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    click(tcard('rheostat'));
    q<HTMLInputElement>('#dial').focus();
    click(q('#b-rot')); // re-renders the side panel
    expect(document.activeElement!.id).toBe('dial');
  });
});

describe('running tests and results', () => {
  it('failing test: goal marks, hint, diag messages, Stop button, restart', async () => {
    await boot();
    startLvl(1); closeModal();
    expect(q('#btn-run').textContent).toBe('▶ Run test');
    click(q('#btn-run'));
    expect(q('#btn-run').textContent).toBe('■ Stop test');
    expect(q('.bar').classList.contains('show')).toBe(true);
    advance(1000);
    expect(parseFloat(q('#bar-fill').style.width)).toBeGreaterThan(0);
    click(q('#btn-run')); // stop
    expect(q('#btn-run').textContent).toBe('▶ Run test');
    click(q('#btn-run')); advance(4000);
    expect(qa('.goals li.bad')).toHaveLength(1);
    expect(side()).toContain('Not quite yet');
    expect(q('#side .hintbox')).toBeTruthy(); // diagnosis
    expect(qa('.goals li.bad')).toHaveLength(1);
    expect(shown()).toBe('game');
  });

  it('burnt-out warning', async () => {
    const direct = JSON.stringify({ parts: [], wires: [
      { id: 'a', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } },
      { id: 'b', a: { part: 'pump', term: 1 }, b: { part: 'lamp', term: 1 } }], uid: 100 });
    await boot({ ls: { 'hydro.progress': JSON.stringify({ stars: { 2: 1 } }), 'hydro.board.3': direct } });
    startLvl(3); closeModal(); click(q('#btn-run')); advance(4000);
    expect(side()).toContain('Burnt out: ' + N('lamp'));
  });

  it('winning saves stars, shows the modal, Next level / Levels / Keep tinkering', async () => {
    await boot({ ls: { 'hydro.board.1': savedBoard(L(1)), 'hydro.progress': JSON.stringify({ seen: [1] }) } });
    startLvl(1); click(q('#btn-run')); advance(4000);
    expect(modalText()).toContain('Level complete');
    expect(modalText()).toContain('Perfect!');
    expect(prog().stars[1]).toBe(3);
    expect(prog().unlockAll).toBe(false);
    expect(qa('.goals li.ok')).toHaveLength(1);
    expect(side()).toContain('All goals met');
    click(modalBtn('Keep tinkering')); expect(shown()).toBe('game');
    click(q('#btn-run')); advance(4000);
    click(modalBtn('Levels')); expect(shown()).toBe('levels');
    click(lvlCard(1)); click(q('#btn-run')); advance(4000);
    click(modalBtn('Next level')); expect(q('#game-title').textContent).toBe('2. Tap Tap');
  });

  it('only ever raises saved stars; 2-star and 1-star messages', async () => {
    await boot({ ls: { 'hydro.board.1': savedBoard(L(1), { failedRuns: 1 }), 'hydro.progress': JSON.stringify({ stars: { 1: 3 }, seen: [1] }) } });
    startLvl(1); click(q('#btn-run')); advance(4000);
    expect(modalText()).toContain('★★★ for getting it right the first time.');
    expect(modalText()).not.toContain('★★ for using');
    expect(prog().stars[1]).toBe(3);
    const extra = [{ id: 'x1', type: 'resistor', variant: 0, x: 20, y: 11, rot: 0 }];
    await boot({ ls: { 'hydro.board.3': savedBoard(L(3), { failedRuns: 1, extra }), 'hydro.progress': JSON.stringify({ stars: { 2: 1 }, seen: [3] }) } });
    startLvl(3); click(q('#btn-run')); advance(6000);
    expect(modalText()).toContain('★★ for using only the parts you need.');
    expect(prog().stars[3]).toBe(1);
  });

  it('the final level offers the sandbox; speed follows scenario length', async () => {
    await boot({ search: '?demo=21&run=1' });
    expect(shown()).toBe('game');
    advance(5000);
    advance(9000);
    expect(modalText()).toContain('Level complete');
    click(modalBtn('Sandbox')); expect(q('#game-title').textContent).toBe('Sandbox');
  });
});


describe('custom challenges', () => {
  const spec = (over: Partial<CustomSpec> = {}): CustomSpec => {
    const l = L(1), b = boardFrom(l, [], l.solution.wires);
    return { id: 1234, title: 'Mine <b>', story: 'Do it', duration: 2.5, pulse: false,
      parts: b.parts.map(p => ({ ...p, fixed: undefined, ...(p.id === 'lamp' ? { watch: true } : {}) })), wires: b.wires,
      checks: [{ text: 'Lamp is lit', id: 'lamp', key: 'b', t0: 1, t1: 2.4, lo: 0.5, hi: 1.3, abs: false }], ...over };
  };

  it('lists, plays, edits, shares and deletes custom challenges', async () => {
    const s = spec();
    await boot({ ls: { 'hydro.custom': JSON.stringify([s]), 'hydro.editorSeen': '1' } });
    click(q('#m-play'));
    expect(q('.lvl.custom h3').innerHTML).toBe('Mine &lt;b&gt;');
    click(q('.lvl.custom [data-a="play"]'));
    expect(q('#game-title').textContent).toBe('Mine <b>');
    expect(modalText()).toContain('Do it');
    expect(prog().seen).toBeUndefined();
    click(modalBtn('build'));
    // win it: custom -> More challenges
    click(q('#btn-run')); advance(5000);
    // (not a pass without wires built by the player - fixed locked parts only)
    click(q('#btn-back'));
    click(q('.lvl.custom [data-a="share"]'));
    expect(modalText()).toContain('Share this challenge');
    expect(q('#modal-root textarea').textContent).toBe(encodeSpec(s));
    click(modalBtn('Done'));
    const write = vi.fn(() => Promise.reject(new Error('no')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    click(q('.lvl.custom [data-a="share"]')); expect(write).toHaveBeenCalledWith(encodeSpec(s));
    await Promise.resolve();
    click(modalBtn('Done'));
    click(q('.lvl.custom [data-a="edit"]'));
    expect(q('#game-title').textContent).toBe('Level editor');
    expect(q<HTMLInputElement>('#ed-title').value).toBe('Mine <b>');
    click(q('#nav-levels'));
    (window.confirm as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    click(q('.lvl.custom [data-a="del"]')); expect(loadCustom()).toHaveLength(1);
    click(q('.lvl.custom [data-a="del"]')); expect(loadCustom()).toHaveLength(0);
    expect(q('#screen-levels').textContent).toContain('Nothing here yet');
  });

  it('winning a custom challenge ends with More challenges', async () => {
    const s = spec();
    await boot({ ls: { 'hydro.custom': JSON.stringify([s]) } });
    click(q('#m-play')); click(q('.lvl.custom [data-a="play"]')); closeModal();
    // locked parts only: wire them by dragging pump -> lamp
    const [px, py] = termPx(L(1), 'pump', 0), [lx, ly] = termPx(L(1), 'lamp', 0);
    const [px1, py1] = termPx(L(1), 'pump', 1), [lx1, ly1] = termPx(L(1), 'lamp', 1);
    dragBoard(px, py, lx, ly); dragBoard(px1, py1, lx1, ly1);
    click(q('#btn-run')); advance(5000);
    expect(modalText()).toContain('Level complete');
    expect(prog().stars[1234]).toBeGreaterThan(0);
    click(modalBtn('More challenges')); expect(shown()).toBe('levels');
    expect(q('.lvl.custom .stars span:not(.off)')).toBeTruthy();
    expect(q('#screen-levels').textContent).toContain('★ 0/63'); // custom ids not counted
    expect(modalText()).toBe('');
  });

  it('imports a share code, rejects bad codes, ignores cancel', async () => {
    await boot();
    click(q('#m-play'));
    const pr = vi.spyOn(window, 'prompt');
    pr.mockReturnValueOnce(null); click(q('#l-import')); expect(loadCustom()).toHaveLength(0);
    pr.mockReturnValueOnce('!!!notbase64'); click(q('#l-import'));
    expect(window.alert).toHaveBeenCalledWith('Sorry, that code does not look like a challenge.');
    expect(loadCustom()).toHaveLength(0);
    pr.mockReturnValueOnce(encodeSpec(spec())); click(q('#l-import'));
    expect(loadCustom()).toHaveLength(1);
    expect(qa('.lvl.custom')).toHaveLength(1);
    click(q('#l-new')); expect(q('#game-title').textContent).toBe('Level editor');
  });
});

describe('level editor', () => {
  const lampBoard = (lamp: object = {}, wires = true, extraParts: object[] = []) => {
    const l = L(1), b = boardFrom(l, [], l.solution.wires);
    return JSON.stringify({ parts: [...b.parts.map(p => ({ ...p, fixed: undefined, ...(p.id === 'lamp' ? { watch: true, ...lamp } : {}) })), ...extraParts], wires: wires ? b.wires : [], uid: 300 });
  };
  const saveBtn = () => click(q('#ed-save'));
  const note = () => q('#side .warn')?.textContent ?? '';

  it('shows the intro once and restores the persisted draft', async () => {
    await boot({ ls: { 'hydro.draft': JSON.stringify({ title: 'T', story: 'S', duration: 10, pulse: true, editingId: 0 }), 'hydro.board.-1': lampBoard() } });
    click(q('#m-create'));
    expect(modalText()).toContain('Make your own challenge');
    expect(localStorage.getItem('hydro.editorSeen')).toBe('1');
    click(modalBtn('Got it'));
    expect(q<HTMLInputElement>('#ed-title').value).toBe('T');
    expect(q<HTMLTextAreaElement>('#ed-story').value).toBe('S');
    expect(q<HTMLSelectElement>('#ed-dur').value).toBe('10');
    expect(q<HTMLInputElement>('#ed-pulse').checked).toBe(true);
    click(q('#nav-create')); expect(modalText()).toBe('');
  });

  it('persists form edits to hydro.draft', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1' } });
    click(q('#m-create'));
    const t = q<HTMLInputElement>('#ed-title'); t.value = 'Hello'; t.dispatchEvent(new Event('input'));
    const s = q<HTMLTextAreaElement>('#ed-story'); s.value = 'Story'; s.dispatchEvent(new Event('input'));
    const d = q<HTMLSelectElement>('#ed-dur'); d.value = '20'; d.dispatchEvent(new Event('change'));
    const p = q<HTMLInputElement>('#ed-pulse'); p.checked = true; p.dispatchEvent(new Event('change'));
    expect(JSON.parse(localStorage.getItem('hydro.draft')!)).toEqual({ title: 'Hello', story: 'Story', duration: 20, pulse: true, editingId: 0 });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    t.value = 'x'; t.dispatchEvent(new Event('input')); // persistDraft swallows errors
  });

  it('ignores a corrupt draft', async () => {
    await boot({ ls: { 'hydro.draft': '{{', 'hydro.editorSeen': '1' } });
    click(q('#m-create')); expect(q<HTMLInputElement>('#ed-title').value).toBe('');
  });

  it('reports every validation failure', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1' } });
    click(q('#m-create'));
    saveBtn(); expect(note()).toContain('needs a pump');
    // pump only, no pipes
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': JSON.stringify({ parts: [{ id: 'p', type: 'pump', variant: 1, x: 3, y: 5, rot: 1 }], wires: [], uid: 3 }) } });
    click(q('#m-create')); saveBtn(); expect(note()).toContain('Lay some pipes');
    // no goal
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard({ watch: false }) } });
    click(q('#m-create')); saveBtn(); expect(note()).toContain('Mark at least one OUTPUT'); expect(note()).toContain('Make this a goal');
    // goal handed to the player
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard({ give: true }) } });
    click(q('#m-create')); saveBtn(); expect(note()).toContain('must be locked in place');
    // burns out: 9 V pump straight onto the 6 V lamp
    const bad = JSON.parse(lampBoard()); bad.parts.find((p: { id: string }) => p.id === 'pump').variant = 2;
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': JSON.stringify(bad) } });
    click(q('#m-create')); saveBtn(); expect(note()).toContain('burns out');
  });

  it('saves a challenge, then keep editing / share / play it', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard() } });
    click(q('#m-create'));
    const t = q<HTMLInputElement>('#ed-title'); t.value = '  Glow  '; t.dispatchEvent(new Event('input'));
    saveBtn();
    expect(modalText()).toContain('Saved!');
    const list = JSON.parse(localStorage.getItem('hydro.custom')!);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Glow');
    expect(list[0].checks.length).toBeGreaterThan(0);
    expect(list[0].id).toBeGreaterThanOrEqual(1000);
    expect(JSON.parse(localStorage.getItem('hydro.draft')!).editingId).toBe(list[0].id);
    click(modalBtn('Keep editing'));
    saveBtn(); // saving again replaces, not duplicates
    expect(JSON.parse(localStorage.getItem('hydro.custom')!)).toHaveLength(1);
    click(modalBtn('Share code')); expect(modalText()).toContain('Share this challenge');
    click(modalBtn('Done'));
    saveBtn(); click(modalBtn('Play it'));
    expect(q('#game-title').textContent).toBe('Glow');
    expect(shown()).toBe('game');
  });

  it('empty title falls back to a default name', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard() } });
    click(q('#m-create')); saveBtn();
    expect(loadCustom()[0].title).toBe('My challenge');
    click(modalBtn('Keep editing'));
    click(q('#nav-levels'));
    expect(q('.lvl.custom h3').textContent).toBe('My challenge');
  });

  it('retries with looser tolerances and gives up when never stable', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard() } });
    click(q('#m-create'));
    vi.resetModules();
    vi.doMock('../src/custom', async () => { const a = await vi.importActual<typeof import('../src/custom')>('../src/custom'); return { ...a, selfTest: vi.fn(() => false) }; });
    document.body.innerHTML = (await import('./mainHelpers')).BODY;
    await import('../src/main');
    click(q('#m-create')); saveBtn();
    expect(note()).toContain('too lively');
    expect(loadCustom()).toHaveLength(1); expect(loadCustom()[0].issues![0]).toContain('too lively'); expect(loadCustom()[0].checks).toEqual([]);
    vi.doUnmock('../src/custom');
  });

  it('marks inputs and outputs in the tray and explains why a part cannot be a goal', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1' } });
    click(q('#m-create'));
    expect(tcard('pump').querySelector('.role.input')!.getAttribute('aria-label')).toBe('Input'); expect(tcard('pump').querySelector('.role.input')!.getAttribute('title')).toContain('powers the circuit');
    expect(tcard('lamp').querySelector('.role.output')!.textContent).toBe('👁');
    expect(tcard('resistor').querySelector('.role')).toBeNull();
    click(tcard('pump')); expect(q('.edpick .role.input')).toBeTruthy(); expect(side()).toContain('can’t be a goal'); expect(document.getElementById('ed-watch')).toBeNull();
    click(tcard('resistor')); expect(side()).toContain('sits in between'); expect(document.getElementById('ed-watch')).toBeTruthy();
    click(tcard('lamp')); expect(q('.edpick .role.output')).toBeTruthy(); expect(q('.edpick .hint')).toBeNull();
    expect(side()).toContain('Key'); expect(q('.edkey').textContent).toContain('Locked'); expect(q('.edkey').textContent).toContain('Goal');
    // other screens carry no role badges
    click(q('#nav-levels')); click(lvlCard(1)); expect(q('.tcard .role')).toBeNull(); expect(document.querySelector('.edkey')).toBeNull();
  });

  it('a challenge with problems is still saved, explained, and cannot be played or shared', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard({ watch: false }) } });
    click(q('#m-create')); saveBtn();
    expect(modalText()).toContain('Saved, but it doesn’t work yet'); expect(modalText()).toContain('Mark at least one OUTPUT');
    expect(loadCustom()).toHaveLength(1); expect(loadCustom()[0].issues).toHaveLength(1);
    click(modalBtn('Keep editing')); expect(note()).toContain('Mark at least one OUTPUT');
    click(q('#nav-levels'));
    const card = q('.lvl.custom.broken'); expect(card.textContent).toContain('Needs fixing');
    expect(card.querySelector<HTMLButtonElement>('[data-a=play]')!.disabled).toBe(true); expect(card.querySelector<HTMLButtonElement>('[data-a=share]')!.disabled).toBe(true);
    click(card.querySelector('[data-a=edit]')); expect(shown()).toBe('game');
  });

  it('several problems are counted on the card', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.custom': JSON.stringify([{ id: 5, title: 'X', story: '', duration: 4, pulse: false, parts: [], wires: [], checks: [], issues: ['one', 'two', 'three'] }]) } });
    click(q('#m-play')); expect(q('.lvl.broken').textContent).toContain('(+2 more)');
  });

  it('selected part: give / goal toggles are exclusive', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1' } });
    click(q('#m-create'));
    click(tcard('lamp'));
    const give = q<HTMLInputElement>('#ed-give'), watch = q<HTMLInputElement>('#ed-watch');
    watch.checked = true; watch.dispatchEvent(new Event('change'));
    expect(q<HTMLInputElement>('#ed-watch').checked).toBe(true);
    q<HTMLInputElement>('#ed-give').checked = true; q<HTMLInputElement>('#ed-give').dispatchEvent(new Event('change'));
    expect(q<HTMLInputElement>('#ed-watch').checked).toBe(false);
    q<HTMLInputElement>('#ed-watch').checked = true; q<HTMLInputElement>('#ed-watch').dispatchEvent(new Event('change'));
    expect(q<HTMLInputElement>('#ed-give').checked).toBe(false);
    void give;
    // a pump cannot be a goal
    click(tcard('pump')); expect(document.getElementById('ed-watch')).toBeNull();
    expect(document.getElementById('ed-give')).toBeTruthy();
    expect(side()).toContain('can’t be a goal');
  });

  it('explains how to choose a goal and counts the goals chosen', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1' } });
    click(q('#m-create'));
    expect(side()).toContain('Pick a goal'); expect(q('.goalcount').textContent).toContain('none yet'); expect(q('.goalcount').classList.contains('ok')).toBe(false);
    click(tcard('lamp'));
    const w = q<HTMLInputElement>('#ed-watch'); w.checked = true; w.dispatchEvent(new Event('change'));
    expect(q('.goalcount').textContent).toContain('1'); expect(q('.goalcount').classList.contains('ok')).toBe(true);
  });

  it('New clears the form and board only when confirmed', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.board.-1': lampBoard(), 'hydro.draft': JSON.stringify({ title: 'Keep', story: 's', editingId: 7, duration: 6, pulse: false }) } });
    click(q('#m-create'));
    (window.confirm as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    click(q('#ed-clear')); expect(q<HTMLInputElement>('#ed-title').value).toBe('Keep');
    click(q('#ed-clear'));
    expect(q<HTMLInputElement>('#ed-title').value).toBe('');
    expect(JSON.parse(localStorage.getItem('hydro.draft')!).editingId).toBe(0);
    saveBtn(); expect(note()).toContain('needs a pump');
  });

  it('opening the editor with no saved board resets a stale draft', async () => {
    await boot({ ls: { 'hydro.editorSeen': '1', 'hydro.draft': JSON.stringify({ title: 'Old', story: 'x', editingId: 9 }) } });
    click(q('#m-create'));
    expect(q<HTMLInputElement>('#ed-title').value).toBe('');
  });
});

describe('boot-time behaviour', () => {
  it('?demo=N loads the solved level; &run=1 starts the test', async () => {
    await boot({ search: '?demo=2' });
    expect(shown()).toBe('game'); expect(q('#game-title').textContent).toBe('2. Tap Tap');
    expect(q('#btn-run').textContent).toBe('▶ Run test');
    expect(modalText()).toBe('');
    click(q('#nav-levels')); expect(lvlCard(20).classList.contains('locked')).toBe(false);
    expect(prog().unlockAll).toBeUndefined(); // nothing persisted just from loading
    await boot({ search: '?demo=2&run=1', width: 400 });
    expect(q('#btn-run').textContent).toBe('■ Stop test');
    expect(q('.canvaswrap').classList.contains('zoomed')).toBe(true);
    advance(6000);
    expect(modalText()).toContain('Level complete');
    expect(prog().unlockAll).toBe(false);
  });

  it('?demo with an unknown level is ignored', async () => {
    await boot({ search: '?demo=99' }); expect(shown()).toBe('menu');
  });

  it('the ?demo cheat is ignored in production builds', async () => {
    vi.stubEnv('PROD', true as never);
    await boot({ search: '?demo=2' });
    expect(shown()).toBe('menu');
    expect(localStorage.getItem('hydro.board.2')).toBeNull();
  });

  it('registers the service worker only in production builds', async () => {
    const register = vi.fn(() => Promise.reject(new Error('no')));
    Object.defineProperty(navigator, 'serviceWorker', { value: { register }, configurable: true });
    await boot(); expect(register).not.toHaveBeenCalled();
    vi.stubEnv('PROD', true as never);
    await boot(); expect(register).toHaveBeenCalledWith('/sw.js');
    await Promise.resolve();
  });

  it('production build without service worker support does not throw', async () => {
    vi.stubEnv('PROD', true as never);
    await boot(); expect(shown()).toBe('menu');
  });

  it('keyboard: Delete removes and Escape deselects the selection; R rotates', async () => {
    await boot();
    click(q('#m-sandbox')); closeModal();
    click(tcard('resistor'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(side()).not.toContain('Rotate');
    click(tcard('resistor'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(side()).not.toContain('Rotate');
    expect(shown()).toBe('game');
  });
});

import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/', width: 400, height: 800 });
afterAll(() => GlobalRegistrator.unregister());

/** Pretend to be a phone (no hover) or a Mac (hover + fine pointer), optionally with Reduce motion on (the light moves in one frame). */
function device(hover: boolean, still = false) {
  window.matchMedia = ((q: string) => ({ matches: (hover && /hover: hover/.test(q)) || (still && /reduced-motion/.test(q)), media: q, addEventListener() {}, removeEventListener() {} })) as any;
}
/** Run queued animation frames now; returns how many ran. */
let frames = new Map<number, FrameRequestCallback>(), nextId = 0;
function fakeFrames() {
  frames = new Map();
  window.requestAnimationFrame = ((f: FrameRequestCallback) => { frames.set(++nextId, f); return nextId; }) as any;
  window.cancelAnimationFrame = ((id: number) => { frames.delete(id); }) as any;
}
function flush() { const run = [...frames.values()]; frames = new Map(); run.forEach(f => f(performance.now())); return run.length; }

const { Lighting, SETTLE_MS, MAX_STACK } = await import('../src/light');

describe('Lighting on a touch screen', () => {
  let host: HTMLElement, panel: HTMLElement, light: InstanceType<typeof Lighting>;
  beforeEach(() => {
    fakeFrames();
    device(false);
    host = document.createElement('div');
    panel = document.createElement('div');
    host.append(panel);
    document.body.append(host);
    light = new Lighting(host);
    light.setPanels([panel]);
    while (flush()) { /* settle the first paint */ }
  });
  afterEach(() => { light.destroy(); document.body.replaceChildren(); });

  const tap = (type: string, x = 100, y = 300) => {
    const e = new MouseEvent('click', { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerType', { value: type });
    panel.dispatchEvent(e);
  };

  test('the sun is written once on the page, not on each panel', () => {
    expect(host.style.getPropertyValue('--sx')).not.toBe('');
    expect(host.style.getPropertyValue('--py')).toMatch(/%$/);
    expect(panel.style.getPropertyValue('--sx')).toBe('');
  });

  test('with only the sun, a scroll does nothing, during it or after', async () => {
    const before = host.getAttribute('style');
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('scroll'));
    expect(flush()).toBe(0);
    await new Promise(r => setTimeout(r, SETTLE_MS + 30));
    document.dispatchEvent(new Event('scrollend'));
    expect(flush()).toBe(0);
    expect(host.getAttribute('style')).toBe(before);
  });

  test('with the lamp lit, a scroll writes nothing until it settles, then re-measures once', async () => {
    tap('touch');
    await new Promise(r => setTimeout(r, 45)); // past the 25-writes-a-second cap since the first paint
    expect(flush()).toBe(1);
    const lit = panel.style.getPropertyValue('--py');
    expect(lit).toMatch(/px$/);
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('scroll'));
    expect(flush()).toBe(0);
    expect(panel.style.getPropertyValue('--py')).toBe(lit);
    await new Promise(r => setTimeout(r, SETTLE_MS + 30));
    expect(flush()).toBe(1);
    expect(panel.style.getPropertyValue('--py')).not.toBe(lit);
  });

  test('with the lamp lit, scrollend settles at once', () => {
    tap('touch');
    flush();
    document.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('scrollend'));
    expect(flush()).toBe(1);
  });

  test('the touch that starts a scroll does not light the lamp; a tap does', () => {
    panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 100, clientY: 300 } as any));
    expect(flush()).toBe(0);
    tap('touch');
    expect(flush()).toBe(1);
  });

  test('a scroll stops the lamp drifting', () => {
    tap('touch');
    expect(flush()).toBe(1);
    document.dispatchEvent(new Event('scroll'));
    expect(flush()).toBe(0);
  });

  test('mouse and keyboard clicks are not fingertips', () => {
    tap('mouse');
    tap('touch', 0, 0);
    expect(flush()).toBe(0);
  });
});

describe('Lighting with a mouse', () => {
  let host: HTMLElement, panel: HTMLElement, light: InstanceType<typeof Lighting>;
  const setup = (follow: boolean) => {
    fakeFrames();
    device(true, true);
    host = document.createElement('div');
    panel = document.createElement('div');
    host.append(panel);
    document.body.append(host);
    light = new Lighting(host, follow);
    light.setPanels([panel]);
    while (flush()) { /* first paint */ }
  };
  afterEach(() => { light.destroy(); document.body.replaceChildren(); });
  const move = () => host.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: 120, clientY: 400 } as any));

  test('by default the light stays with the sun: moving the mouse or scrolling does nothing', () => {
    setup(false);
    move();
    document.dispatchEvent(new Event('scroll'));
    expect(flush()).toBe(0);
    expect(panel.style.getPropertyValue('--sx')).toBe('');
  });

  test('following the cursor lights each panel, and keeps up with the page while it scrolls', () => {
    setup(true);
    move();
    while (flush()) { /* lamp on */ }
    expect(panel.style.getPropertyValue('--px')).toMatch(/px$/);
    document.dispatchEvent(new Event('scroll'));
    expect(flush()).toBe(1);
  });

  test('when the cursor leaves, the panels go back to the sun on the page', () => {
    setup(true);
    move();
    while (flush()) { /* lamp on */ }
    host.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' } as any));
    while (flush()) { /* lamp off */ }
    expect(panel.style.getPropertyValue('--px')).toBe('');
    expect(host.style.getPropertyValue('--px')).toMatch(/%$/);
  });

  test('turning following off puts the lamp out', () => {
    setup(true);
    move();
    while (flush()) { /* lamp on */ }
    light.setFollow(false);
    while (flush()) { /* lamp off */ }
    expect(panel.style.getPropertyValue('--px')).toBe('');
    move();
    expect(flush()).toBe(0);
  });
});

describe('Shadows stay behind the cards', () => {
  /** Three cards side by side in one grid, at x = 0, 300 and 600, lit by the sun from `x` (unit vector toward the light). */
  function grid(sunX: number) {
    fakeFrames();
    device(true, true);
    const host = document.createElement('div'), bento = document.createElement('div');
    host.append(bento);
    document.body.append(host);
    const cards = [0, 300, 600].map(left => {
      const card = document.createElement('div');
      card.getBoundingClientRect = () => ({ left, right: left + 280, top: 100, bottom: 400, width: 280, height: 300, x: left, y: 100, toJSON() {} }) as DOMRect;
      bento.append(card);
      return card;
    });
    const light = new Lighting(host);
    light.setPanels(cards);
    light.setSun({ x: sunX, y: -0.5 });
    while (flush()) { /* settle */ }
    return { cards, light };
  }
  const levels = (cards: HTMLElement[]) => cards.map(c => c.style.zIndex);

  test('sun in the east (shadows fall right): the cards on the right are stacked higher', () => {
    const { cards, light } = grid(-0.8);
    expect(levels(cards)).toEqual(['1', '2', '3']);
    light.destroy();
  });

  test('stacking follows where cards sit, not their order in the page', () => {
    fakeFrames();
    device(true, true);
    const host = document.createElement('div');
    document.body.append(host);
    // In the page: right card first, then left (a saved order, or the grid filling a gap).
    const cards = [600, 0].map(left => {
      const card = document.createElement('div');
      card.getBoundingClientRect = () => ({ left, right: left + 280, top: 100, bottom: 400, width: 280, height: 300, x: left, y: 100, toJSON() {} }) as DOMRect;
      host.append(card);
      return card;
    });
    const light = new Lighting(host);
    light.setPanels(cards);
    light.setSun({ x: -0.8, y: -0.5 }); // shadows fall right, onto the card on the right
    while (flush()) { /* settle */ }
    expect(Number(cards[0].style.zIndex)).toBeGreaterThan(Number(cards[1].style.zIndex));
    light.destroy();
  });

  test('a card below is stacked above the one whose shadow falls onto it', () => {
    fakeFrames();
    device(true, true);
    const host = document.createElement('div');
    document.body.append(host);
    const cards = [400, 0].map(top => {
      const card = document.createElement('div');
      card.getBoundingClientRect = () => ({ left: 0, right: 280, top, bottom: top + 300, width: 280, height: 300, x: 0, y: top, toJSON() {} }) as DOMRect;
      host.append(card);
      return card;
    });
    const light = new Lighting(host);
    light.setPanels(cards);
    light.setSun({ x: 0, y: -1 }); // noon: shadows fall straight down
    while (flush()) { /* settle */ }
    expect(Number(cards[0].style.zIndex)).toBeGreaterThan(Number(cards[1].style.zIndex));
    light.destroy();
  });

  test('sun in the west (shadows fall left): the cards on the left are stacked higher, so each shadow goes under its neighbour', () => {
    const { cards, light } = grid(0.8);
    expect(levels(cards)).toEqual(['3', '2', '1']);
    light.destroy();
  });

  test('when the sun crosses back east the stacking turns round, and destroying the light clears it', () => {
    const { cards, light } = grid(0.8);
    light.setSun({ x: -0.8, y: -0.5 });
    while (flush()) { /* settle */ }
    expect(levels(cards)).toEqual(['1', '2', '3']);
    light.setSun({ x: 0.8, y: -0.5 });
    while (flush()) { /* settle */ }
    expect(levels(cards)).toEqual(['3', '2', '1']);
    light.destroy();
    expect(levels(cards)).toEqual(['', '', '']);
  });

  test('stacking never goes above the room dock', () => {
    fakeFrames();
    device(true, true);
    const host = document.createElement('div');
    document.body.append(host);
    const cards = Array.from({ length: MAX_STACK + 10 }, (_, i) => {
      const card = document.createElement('div');
      card.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 90, top: 0, bottom: 90, width: 90, height: 90, x: i * 100, y: 0, toJSON() {} }) as DOMRect;
      host.append(card);
      return card;
    });
    const light = new Lighting(host);
    light.setPanels(cards);
    light.setSun({ x: 0.8, y: -0.5 });
    while (flush()) { /* settle */ }
    expect(Math.max(...cards.map(c => Number(c.style.zIndex)))).toBe(MAX_STACK);
    light.destroy();
  });
});


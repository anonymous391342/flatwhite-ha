import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/lovelace/0' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); document.head.replaceChildren(); document.documentElement.style.backgroundColor = ''; localStorage.clear(); });

const { FlatwhiteHomeCard } = await import('../src/home');
if (!customElements.get('flatwhite-home-card')) customElements.define('flatwhite-home-card', FlatwhiteHomeCard);

/** The home card on a page whose own colour is Home Assistant's dark grey. */
function home(dark: boolean) {
  document.documentElement.style.backgroundColor = 'rgb(17, 17, 17)';
  const meta = document.createElement('meta'); meta.name = 'theme-color'; meta.content = '#111111'; document.head.append(meta);
  const hass: any = {
    states: { 'sun.sun': { entity_id: 'sun.sun', state: 'above_horizon', attributes: { azimuth: 180, elevation: 10 } } },
    entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: dark }, user: { is_admin: false },
    config: { latitude: 53.16, longitude: 8.24 }, locale: { language: 'en-GB' },
    connection: { connected: true }, callWS: async () => [], callService: async () => {},
  };
  const card = document.createElement('flatwhite-home-card') as any;
  card.setConfig({ discover: false });
  document.body.append(card);
  card.hass = hass;
  return { card, meta };
}

describe('The page behind the card takes the backdrop colour (Safari fills its bars with it)', () => {
  test('at the top of the page, Home Assistant\'s colour stays (the status bar sits on it)', () => {
    const { meta } = home(true);
    expect(document.documentElement.style.backgroundColor).toBe('rgb(17, 17, 17)');
    expect(meta.content).toBe('#111111');
  });

  test('scrolled down, the page takes the backdrop\'s bottom colour, and it goes back at the top', () => {
    const { card, meta } = home(true);
    const page = card.shadowRoot.querySelector('.home') as HTMLElement;
    let top = -5000;
    page.getBoundingClientRect = () => ({ top, height: 6000, bottom: top + 6000, left: 0, right: 400, width: 400, x: 0, y: top, toJSON() {} }) as DOMRect;
    document.dispatchEvent(new Event('scroll'));
    expect(document.documentElement.style.backgroundColor).not.toBe('rgb(17, 17, 17)');
    expect(meta.content).not.toBe('#111111');
    top = 0;
    document.dispatchEvent(new Event('scroll'));
    expect(document.documentElement.style.backgroundColor).toBe('rgb(17, 17, 17)');
    expect(meta.content).toBe('#111111');
  });

  test('leaving the dashboard puts Home Assistant\'s colours back', () => {
    const { card, meta } = home(false);
    card.remove();
    expect(document.documentElement.style.backgroundColor).toBe('rgb(17, 17, 17)');
    expect(meta.content).toBe('#111111');
  });
});

describe('backdropEdges', async () => {
  const { backdropEdges } = await import('../src/daylight');
  test('every backdrop has its own top and bottom colour, in light and dark', () => {
    const sky = ['#6a45ff', '#d04fd8', '#ff7d98', '#2f6df2', '#7b4fe0'];
    for (const bd of ['stone', 'coffee', 'sky']) for (const dark of [false, true]) {
      const e = backdropEdges(bd, dark, sky)!;
      expect(e.top).toMatch(/^#[0-9a-f]{6}$/i);
      expect(e.bottom).toMatch(/^#[0-9a-f]{6}$/i);
      expect(e.top).not.toBe(e.bottom);
    }
  });
  test('the sky needs its colours first', () => {
    expect(backdropEdges('sky', true)).toBeUndefined();
  });
});

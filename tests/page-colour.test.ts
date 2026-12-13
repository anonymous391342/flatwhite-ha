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
  test('while shown, the page and theme colour follow the backdrop, not Home Assistant', () => {
    const { meta } = home(true);
    const bg = document.documentElement.style.backgroundColor;
    expect(bg).not.toBe('');
    expect(bg).not.toBe('rgb(17, 17, 17)');
    expect(meta.content).not.toBe('#111111');
  });

  test('leaving the dashboard puts Home Assistant\'s colours back', () => {
    const { card, meta } = home(false);
    card.remove();
    expect(document.documentElement.style.backgroundColor).toBe('rgb(17, 17, 17)');
    expect(meta.content).toBe('#111111');
  });
});

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/lovelace/0' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

const { FlatwhiteHomeCard } = await import('../src/home');
const { daylight, solarPosition } = await import('../src/daylight');
if (!customElements.get('flatwhite-home-card')) customElements.define('flatwhite-home-card', FlatwhiteHomeCard);

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const entity = (entity_id: string, state: string, attributes = {}) => ({ entity_id, state, attributes });
/** Oldenburg, a minute before sunrise on 10 December (sun.sun as Home Assistant reported it). */
const SUN = { azimuth: 128.56, elevation: -0.84 };

function card() {
  const states: Record<string, any> = {
    'sun.sun': entity('sun.sun', 'below_horizon', SUN),
    'light.lamp': entity('light.lamp', 'off', { friendly_name: 'Lamp' }),
  };
  const hass: any = {
    states, entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: false }, user: { is_admin: false },
    config: { latitude: 53.1641711, longitude: 8.244205 }, locale: { language: 'en-GB' },
    connection: { connected: true }, callWS: async () => ({}), callService: async () => {},
  };
  const home = document.createElement('flatwhite-home-card') as any;
  home.setConfig({ discover: false, lights: [{ entity: 'light.lamp', name: 'Lamp' }] });
  document.body.append(home);
  home.hass = hass;
  const root = home.shadowRoot as ShadowRoot;
  const page = () => root.querySelector<HTMLElement>('.home')!;
  const day = () => root.querySelector<HTMLButtonElement>('.daylight-button')!;
  const play = () => root.querySelector<HTMLButtonElement>('.daylight-play')!;
  return { home, hass, root, page, day, play };
}

describe('Daylight on the home card', () => {
  test('is off by default: the page keeps its white light and the play button is hidden', () => {
    const { page, day, play } = card();
    expect(day().getAttribute('aria-pressed')).toBe('false');
    expect(page().classList.contains('daylight')).toBe(false);
    expect(page().style.getPropertyValue('--sun')).toBe('');
    expect(play().hidden).toBe(true);
  });

  test('turned on, the page takes the colour and direction of the sun outside, and remembers it', async () => {
    const { page, day, play } = card();
    day().click();
    const light = daylight(SUN);
    expect(page().classList.contains('daylight')).toBe(true);
    expect(page().style.getPropertyValue('--sun')).toBe(light.color);
    expect(page().style.getPropertyValue('--len')).toBe(light.shadow.len.toFixed(2));
    await wait(40);
    expect(page().style.getPropertyValue('--sx')).toBe((-light.dir.x).toFixed(2));
    expect(day().title).toContain('sunrise');
    expect(play().hidden).toBe(false);
    expect(JSON.parse(localStorage.getItem('flatwhite-home') || '{}').daylight).toBe('on');
  });

  test('turned off again, the white light comes back', () => {
    const { page, day } = card();
    day().click();
    day().click();
    expect(page().classList.contains('daylight')).toBe(false);
    expect(page().style.getPropertyValue('--sun')).toBe('');
    expect(page().style.getPropertyValue('--len')).toBe('');
  });

  test('plays the day on from now, so nothing jumps when it starts', async () => {
    const { root, page, day, play } = card();
    day().click();
    const before = Date.now();
    play().click();
    expect(play().getAttribute('aria-pressed')).toBe('true');
    await wait(120);
    // About 0.12 s of a 60 s day: a few minutes on from the real time.
    const [h, m] = (root.querySelector('.clock')?.textContent || '').split(':').map(Number);
    const now = new Date(before), shown = h * 60 + m, real = now.getHours() * 60 + now.getMinutes();
    expect(((shown - real) % 1440 + 1440) % 1440).toBeLessThan(12);
    // The light is the sun worked out for that moment from home's location.
    const at = new Date(before);
    at.setHours(h, m, 0, 0);
    const expected = daylight(solarPosition(at, 53.1641711, 8.244205)).color;
    const channels = (c: string) => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    const got = channels(page().style.getPropertyValue('--sun')), want = channels(expected);
    expect(Math.max(...got.map((v, i) => Math.abs(v - want[i])))).toBeLessThan(16);
  });

  test('stopping glides back to the light outside instead of switching to it', async () => {
    const { page, day, play } = card();
    day().click();
    play().click();
    await wait(80);
    const playing = page().style.getPropertyValue('--sun');
    play().click();
    expect(play().getAttribute('aria-pressed')).toBe('false');
    const outside = daylight(SUN).color;
    if (playing !== outside) expect(page().style.getPropertyValue('--sun')).not.toBe(outside);
    // The glide back takes RETURN_MS (2.25 s), so wait a little longer than that.
    await wait(2450);
    expect(page().style.getPropertyValue('--sun')).toBe(outside);
  });

  test('turning Daylight off while playing stops at once and clears the light', async () => {
    const { page, day, play } = card();
    day().click();
    play().click();
    await wait(60);
    day().click();
    expect(play().hidden).toBe(true);
    expect(page().style.getPropertyValue('--sun')).toBe('');
    await wait(60);
    expect(page().style.getPropertyValue('--sun')).toBe('');
  });
});

describe('solarPosition', () => {
  test('agrees with Home Assistant\'s sun.sun for Oldenburg to within a degree', () => {
    const p = solarPosition(new Date('2026-12-10T07:28:08Z'), 53.1641711, 8.244205);
    expect(Math.abs(p.azimuth - 128.56)).toBeLessThan(1);
    expect(Math.abs(p.elevation - -0.84)).toBeLessThan(1);
  });

  test('a December noon in Oldenburg is low in the south; a June noon high', () => {
    const dec = solarPosition(new Date('2026-12-10T11:20:00Z'), 53.16, 8.24);
    const jun = solarPosition(new Date('2026-06-21T11:30:00Z'), 53.16, 8.24);
    expect(Math.abs(dec.azimuth - 180)).toBeLessThan(3);
    expect(dec.elevation).toBeGreaterThan(12);
    expect(dec.elevation).toBeLessThan(16);
    expect(jun.elevation).toBeGreaterThan(58);
  });
});

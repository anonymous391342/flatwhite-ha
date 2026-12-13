import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

/**
 * A Home Assistant update that changes nothing must change nothing on the page. Cards that rewrote their text (or a
 * chart's SVG) with the same content on every update made Safari move the page when it was scrolled to the bottom.
 */
const { FlatwhiteClimateCard } = await import('../src/climate-card');
const { FlatwhiteClimateScaleCard } = await import('../src/climate-scale');
const { FlatwhiteClimateRingsCard } = await import('../src/climate-rings');
const { FlatwhiteClimateAiringCard } = await import('../src/climate-airing');
const { FlatwhiteClimateAdvisorCard } = await import('../src/climate-advisor');
const { FlatwhiteHumidifierCard } = await import('../src/humidifier');

const e = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state, attributes, last_changed: '2026-12-13T10:00:00Z', last_updated: '2026-12-13T10:00:00Z' });
const states = {
  'sensor.lr_temp': e('sensor.lr_temp', '21.4', { unit_of_measurement: '°C' }),
  'sensor.lr_hum': e('sensor.lr_hum', '48', { unit_of_measurement: '%' }),
  'sensor.lr_co2': e('sensor.lr_co2', '812', { unit_of_measurement: 'ppm' }),
  'sensor.br_temp': e('sensor.br_temp', '18.9', { unit_of_measurement: '°C' }),
  'sensor.br_hum': e('sensor.br_hum', '55', { unit_of_measurement: '%' }),
  'sensor.br_co2': e('sensor.br_co2', '640', { unit_of_measurement: 'ppm' }),
  'weather.home': e('weather.home', 'cloudy', { temperature: 4, humidity: 80 }),
  'humidifier.lr': e('humidifier.lr', 'on', { humidity: 50, current_humidity: 48, action: 'humidifying' }),
};
const rooms = [
  { name: 'Living room', temperature: 'sensor.lr_temp', humidity: 'sensor.lr_hum', co2: 'sensor.lr_co2' },
  { name: 'Bedroom', temperature: 'sensor.br_temp', humidity: 'sensor.br_hum', co2: 'sensor.br_co2' },
];
const hass = () => ({
  states: { ...states }, entities: {}, devices: {}, areas: {}, themes: { darkMode: false }, locale: { language: 'en-GB' },
  config: { latitude: 53.16, longitude: 8.24 }, connection: { connected: true },
  callService: async () => {}, callWS: async (m: any) => (String(m?.type).endsWith('/list') ? [] : {}),
});

const cards: [string, any, Record<string, unknown>][] = [
  ['flatwhite-climate-card', FlatwhiteClimateCard, { rooms }],
  ['flatwhite-climate-scale-card', FlatwhiteClimateScaleCard, { rooms }],
  ['flatwhite-climate-rings-card', FlatwhiteClimateRingsCard, { rooms }],
  ['flatwhite-climate-airing-card', FlatwhiteClimateAiringCard, { rooms }],
  ['flatwhite-climate-advisor-card', FlatwhiteClimateAdvisorCard, { rooms, outdoor: 'weather.home' }],
  ['flatwhite-humidifier-card', FlatwhiteHumidifierCard, { sensor: 'sensor.lr_hum', humidifiers: ['humidifier.lr'] }],
];

describe('an update that changes nothing changes nothing on the page', () => {
  for (const [tag, cls, config] of cards) {
    test(tag, async () => {
      if (!customElements.get(tag)) customElements.define(tag, cls);
      const card = document.createElement(tag) as any;
      card.setConfig(config);
      document.body.append(card);
      card.hass = hass();
      await new Promise((r) => setTimeout(r, 20));
      // The same states again, as a new object, the way Home Assistant sends an unrelated update.
      const changes: string[] = [];
      const mo = new MutationObserver((rs) => {
        for (const r of rs) {
          if (r.type === 'attributes') continue; // attributes are written with setAttr and only change on a real change
          const where = (r.target as Element).nodeName === '#text' ? (r.target.parentNode as Element)?.className : (r.target as Element).className;
          changes.push(`${r.type} in .${where}`);
        }
      });
      mo.observe(card.shadowRoot, { subtree: true, childList: true, characterData: true });
      card.hass = hass();
      await new Promise((r) => setTimeout(r, 20));
      mo.disconnect();
      expect(changes).toEqual([]);
      card.remove();
    });
  }
});

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

const { FlatwhiteRoomLightsCard, KEEP_OFF_LABEL, KEEP_ON_LABEL } = await import('../src/room-lights');
if (!customElements.get('flatwhite-room-lights-card')) customElements.define('flatwhite-room-lights-card', FlatwhiteRoomLightsCard);

const settle = () => new Promise((r) => setTimeout(r, 0));

/**
 * The office with two lights: a desk lamp that fades, and the Dyson (light.living_room_lamp), which switches at once.
 * The entity registry keeps each light's labels; callWS reads and writes them the way Home Assistant does.
 */
function setup(desk: 'on' | 'off', labels: Record<string, string[]> = {}) {
  const states: Record<string, any> = {
    'light.desk': { entity_id: 'light.desk', state: desk, attributes: { friendly_name: 'Desk', supported_color_modes: ['brightness'], brightness: desk === 'on' ? 255 : undefined } },
    'light.living_room_lamp': { entity_id: 'light.living_room_lamp', state: 'off', attributes: { friendly_name: 'Dyson', supported_color_modes: ['brightness'] } },
  };
  const entities: Record<string, any> = {
    'light.desk': { entity_id: 'light.desk', labels: labels['light.desk'] ?? [] },
    'light.living_room_lamp': { entity_id: 'light.living_room_lamp', labels: labels['light.living_room_lamp'] ?? [] },
  };
  const services: unknown[][] = [];
  const writes: { entity_id: string; labels: string[] }[] = [];
  const hass: any = {
    states, entities, devices: {}, areas: {}, user: { is_admin: true }, connection: { connected: true }, locale: { language: 'en-GB' },
    callService: async (...a: unknown[]) => { services.push(a); },
    callWS: async (msg: any) => {
      if (msg.type === 'config/entity_registry/get') return { ...entities[msg.entity_id] };
      if (msg.type === 'config/entity_registry/update') { writes.push({ entity_id: msg.entity_id, labels: msg.labels }); entities[msg.entity_id].labels = msg.labels; return {}; }
      return {};
    },
  };
  const card = document.createElement('flatwhite-room-lights-card') as any;
  card.setConfig({ rooms: [{ id: 'office', name: 'Office' }], lights: [{ entity: 'light.desk', room: 'office', name: 'Desk' }, { entity: 'light.living_room_lamp', room: 'office', name: 'Dyson' }] });
  document.body.append(card);
  card.hass = hass;
  const root = card.shadowRoot as ShadowRoot;
  const row = (id: string) => root.querySelector<HTMLElement>(`.row[data-entity="${id}"]`)!;
  return { card, hass, root, row, services, writes };
}

describe('Room lights: a tap fades the light and holds it against the automations', () => {
  test('turning a light on fades it in over 2 s and holds it on (keep_on), dropping keep_off', async () => {
    const { row, services, writes } = setup('off', { 'light.desk': [KEEP_OFF_LABEL, 'kitchen'] });
    row('light.desk').querySelector<HTMLButtonElement>('.bulb')!.click();
    await settle();
    expect(services).toEqual([['light', 'turn_on', { entity_id: 'light.desk', transition: 2 }]]);
    expect(writes).toEqual([{ entity_id: 'light.desk', labels: ['kitchen', KEEP_ON_LABEL] }]);
  });

  test('turning a light off fades it out and holds it off (keep_off), dropping keep_on', async () => {
    const { row, services, writes } = setup('on', { 'light.desk': [KEEP_ON_LABEL] });
    row('light.desk').querySelector<HTMLButtonElement>('.bulb')!.click();
    await settle();
    expect(services).toEqual([['light', 'turn_off', { entity_id: 'light.desk', transition: 2 }]]);
    expect(writes).toEqual([{ entity_id: 'light.desk', labels: [KEEP_OFF_LABEL] }]);
  });

  test('a light that fades by itself (the Dyson) switches at once: no transition sent', async () => {
    const { row, services } = setup('off');
    row('light.living_room_lamp').querySelector<HTMLButtonElement>('.bulb')!.click();
    await settle();
    expect(services).toEqual([['light', 'turn_on', { entity_id: 'light.living_room_lamp' }]]);
  });
});

describe('Room lights: the lock and Unlock let a hold go', () => {
  test('a held light shows a pressed lock on its row, on lights that are on too', () => {
    const { row } = setup('on', { 'light.desk': [KEEP_ON_LABEL] });
    const lock = row('light.desk').querySelector<HTMLButtonElement>('.lock')!;
    expect(lock.hidden).toBe(false);
    expect(lock.classList.contains('kept')).toBe(true);
    expect(lock.getAttribute('aria-pressed')).toBe('true');
    expect(lock.getAttribute('aria-label')).toContain('held on');
  });

  test('tapping a held lock lets the light go: both hold labels removed, other labels kept', async () => {
    const { row, writes } = setup('on', { 'light.desk': ['kitchen', KEEP_ON_LABEL] });
    row('light.desk').querySelector<HTMLButtonElement>('.lock')!.click();
    await settle();
    expect(writes).toEqual([{ entity_id: 'light.desk', labels: ['kitchen'] }]);
  });

  test('tapping a free lock holds the light where it is (off stays off)', async () => {
    const { row, writes } = setup('off');
    row('light.desk').querySelector<HTMLButtonElement>('.lock')!.click();
    await settle();
    expect(writes).toEqual([{ entity_id: 'light.desk', labels: [KEEP_OFF_LABEL] }]);
  });

  test('Unlock lets every light in the room go, and leaves lights without a hold alone', async () => {
    const { root, writes } = setup('on', { 'light.desk': [KEEP_ON_LABEL] , 'light.living_room_lamp': [] });
    const unlock = [...root.querySelectorAll<HTMLButtonElement>('.chip')].find((b) => b.textContent === 'Unlock')!;
    unlock.click();
    await settle();
    expect(writes).toEqual([{ entity_id: 'light.desk', labels: [] }]);
  });

  test('without admin rights there is no lock: labels can\'t be changed', () => {
    const s = setup('off');
    s.hass.user = { is_admin: false };
    s.card.hass = { ...s.hass };
    expect(s.row('light.desk').querySelector<HTMLButtonElement>('.lock')!.hidden).toBe(true);
  });
});

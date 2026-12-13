import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/lovelace/0' });
afterAll(() => GlobalRegistrator.unregister());

const { FlatwhiteMaintenanceCard } = await import('../src/maintenance');
if (!customElements.get('flatwhite-maintenance-card')) customElements.define('flatwhite-maintenance-card', FlatwhiteMaintenanceCard);
const { FlatwhiteHomeCard } = await import('../src/home');
if (!customElements.get('flatwhite-home-card')) customElements.define('flatwhite-home-card', FlatwhiteHomeCard);
const { resetPillPicks } = await import('../src/pill-picks');

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); resetPillPicks(); });
const settle = () => new Promise(r => setTimeout(r, 0));

const p = (n: number) => String(n).padStart(2, '0');
const day = (n: number) => { const t = new Date(); const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + n, 9); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const tasks = [
  { name: 'General waste', next: 'sensor.bin', attention_days: 2, next_label: 'Pickup' },
  { name: 'Toothbrush', last_done: 'input_datetime.toothbrush', every_days: 7, icon: 'mdi:toothbrush' },
];
/** Home Assistant with a bin collected tomorrow and a toothbrush due in three days; user data kept in `store`. */
function hass(store: Record<string, unknown>) {
  const sent: any[] = [];
  return {
    sent,
    hass: {
      states: {
        'sensor.bin': { entity_id: 'sensor.bin', state: 'x', attributes: { [day(1)]: 'Restabfall' } },
        'input_datetime.toothbrush': { entity_id: 'input_datetime.toothbrush', state: `${day(-4)} 09:00:00`, attributes: {} },
        'sun.sun': { entity_id: 'sun.sun', state: 'above_horizon', attributes: { azimuth: 180, elevation: 10 } },
      },
      entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: false }, user: { is_admin: false },
      config: { latitude: 53.16, longitude: 8.24 }, locale: { language: 'en-GB' }, connection: { connected: true },
      callService: async () => {},
      callWS: async (m: any) => {
        sent.push(m);
        if (m.type === 'frontend/get_user_data') return { value: store[m.key] ?? null };
        if (m.type === 'frontend/set_user_data') { store[m.key] = m.value; return null; }
        return [];
      },
    } as any,
  };
}

describe('Picking maintenance rows for Happening now', () => {
  test('Choose puts a checkbox on every row; a tap ticks it; Save keeps it in Home Assistant', async () => {
    const store: Record<string, unknown> = {};
    const { hass: h, sent } = hass(store);
    const card = document.createElement('flatwhite-maintenance-card') as any;
    card.setConfig({ tasks });
    document.body.append(card);
    card.hass = h;
    await settle();
    const root = card.shadowRoot as ShadowRoot;
    const choose = [...root.querySelectorAll('.sheet button')].find(b => b.textContent === 'Choose') as HTMLButtonElement;
    choose.click();
    for (const id of ['sensor.bin', 'input_datetime.toothbrush']) expect((root.querySelector(`[data-id="${id}"] .pick`) as HTMLElement).hidden).toBe(false);
    const bin = root.querySelector('[data-id="sensor.bin"]') as HTMLElement;
    (bin.querySelector('.item-main') as HTMLButtonElement).click();
    expect(bin.querySelector('.pick')!.classList.contains('on')).toBe(true);
    expect(bin.querySelector('.item-main')!.getAttribute('aria-checked')).toBe('true');
    (root.querySelector('.pick-bar .save') as HTMLButtonElement).click();
    await settle(); await settle();
    expect(sent.some(m => m.type === 'frontend/set_user_data')).toBe(true);
    expect(store['flatwhite-maintenance-pills']).toEqual(['sensor.bin']);
    expect((root.querySelector('.pick-bar') as HTMLElement).hidden).toBe(true);
    expect((bin.querySelector('.pick') as HTMLElement).hidden).toBe(true);
  });

  test('Cancel leaves the picks as they were', async () => {
    const store: Record<string, unknown> = { 'flatwhite-maintenance-pills': ['sensor.bin'] };
    const { hass: h, sent } = hass(store);
    const card = document.createElement('flatwhite-maintenance-card') as any;
    card.setConfig({ tasks });
    document.body.append(card);
    card.hass = h;
    await settle();
    const root = card.shadowRoot as ShadowRoot;
    ([...root.querySelectorAll('.sheet button')].find(b => b.textContent === 'Choose') as HTMLButtonElement).click();
    const bin = root.querySelector('[data-id="sensor.bin"]') as HTMLElement;
    expect(bin.querySelector('.pick')!.classList.contains('on')).toBe(true);
    (bin.querySelector('.item-main') as HTMLButtonElement).click();
    ([...root.querySelectorAll('.pick-bar button')].find(b => b.textContent === 'Cancel') as HTMLButtonElement).click();
    expect(sent.some(m => m.type === 'frontend/set_user_data')).toBe(false);
    expect(store['flatwhite-maintenance-pills']).toEqual(['sensor.bin']);
  });

  test('a picked row that needs attention is a pill in Happening now; one not picked is not', async () => {
    for (const [picks, shows] of [[['sensor.bin'], true], [[], false]] as const) {
      const { hass: h } = hass({ 'flatwhite-maintenance-pills': picks });
      const card = document.createElement('flatwhite-home-card') as any;
      card.setConfig({ discover: false, maintenance: { tasks } });
      document.body.append(card);
      card.hass = h;
      await settle(); await settle();
      card.hass = { ...h, states: { ...h.states } };
      const pill = card.shadowRoot.querySelector('[data-key="maint:sensor.bin"]') as HTMLElement | null;
      expect(!!pill).toBe(shows);
      if (pill) { expect(pill.textContent).toContain('General waste'); expect(pill.textContent).toContain('Pickup tomorrow'); }
      card.remove();
      resetPillPicks();
    }
  });

  test('maintenance pills are red and glow, lead the bar, most overdue first', async () => {
    const { hass: h } = hass({ 'flatwhite-maintenance-pills': ['sensor.bin', 'input_datetime.toothbrush'] });
    h.states['input_datetime.toothbrush'] = { entity_id: 'input_datetime.toothbrush', state: `${day(-10)} 09:00:00`, attributes: {} };
    const card = document.createElement('flatwhite-home-card') as any;
    card.setConfig({ discover: false, maintenance: { tasks } });
    document.body.append(card);
    card.hass = h;
    await settle(); await settle();
    card.hass = { ...h, states: { ...h.states } };
    const pills = [...card.shadowRoot.querySelectorAll('.activity[data-key]')] as HTMLElement[];
    const keys = pills.map(p => p.dataset.key);
    expect(keys.slice(0, 2)).toEqual(['task:Toothbrush', 'maint:sensor.bin']);
    for (const p of pills.slice(0, 2)) { expect(p.classList.contains('tone-red')).toBe(true); expect(p.classList.contains('attention')).toBe(true); }
  });
});

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

const { FlatwhiteVacuumDockCard } = await import('../src/vacuum-dock');
const { FlatwhiteHomeCard } = await import('../src/home');
if (!customElements.get('flatwhite-vacuum-dock-card')) customElements.define('flatwhite-vacuum-dock-card', FlatwhiteVacuumDockCard);
if (!customElements.get('flatwhite-home-card')) customElements.define('flatwhite-home-card', FlatwhiteHomeCard);

const OBJ = 'z60_ultra_roller_complete';
const VAC = `vacuum.${OBJ}`;

function ent(entity_id: string, state: string, attributes: Record<string, unknown> = {}) {
  return { entity_id, state, attributes };
}

function makeHass(overrides: Record<string, any> = {}, calls: { domain: string; service: string; data: any }[] = []) {
  const states: Record<string, any> = {
    [VAC]: ent(VAC, 'docked', {
      battery_level: 88,
      rooms: "[{'id': 1, 'name': 'Kitchen'}, {'id': 2, 'name': 'Hallway'}, {'id': 3, 'name': 'Bathroom'}]",
    }),
    [`sensor.${OBJ}_battery_level`]: ent(`sensor.${OBJ}_battery_level`, '88'),
    [`binary_sensor.${OBJ}_charging_state`]: ent(`binary_sensor.${OBJ}_charging_state`, 'on'),
    [`select.${OBJ}_cleaning_mode`]: ent(`select.${OBJ}_cleaning_mode`, 'sweeping_and_mopping', {
      options: ['sweeping', 'mopping', 'sweeping_and_mopping', 'mopping_after_sweeping'],
    }),
    [`select.${OBJ}_suction_level`]: ent(`select.${OBJ}_suction_level`, 'standard', {
      options: ['quiet', 'standard', 'strong', 'turbo'],
    }),
    [`select.${OBJ}_mop_pad_humidity`]: ent(`select.${OBJ}_mop_pad_humidity`, 'moist', {
      options: ['slightly_dry', 'moist', 'wet'],
    }),
    [`select.${OBJ}_cleaning_route`]: ent(`select.${OBJ}_cleaning_route`, 'standard', {
      options: ['quick', 'standard', 'intensive', 'deep'],
    }),
    [`sensor.${OBJ}_self_wash_base_status`]: ent(`sensor.${OBJ}_self_wash_base_status`, 'idle'),
    [`sensor.${OBJ}_drying_progress`]: ent(`sensor.${OBJ}_drying_progress`, '0'),
    [`sensor.${OBJ}_drying_left`]: ent(`sensor.${OBJ}_drying_left`, '0'),
    [`sensor.${OBJ}_clean_water_tank_status`]: ent(`sensor.${OBJ}_clean_water_tank_status`, 'ok'),
    [`sensor.${OBJ}_dirty_water_tank_status`]: ent(`sensor.${OBJ}_dirty_water_tank_status`, 'ok'),
    [`sensor.${OBJ}_dust_bag_status`]: ent(`sensor.${OBJ}_dust_bag_status`, 'ok'),
    [`sensor.${OBJ}_detergent_status`]: ent(`sensor.${OBJ}_detergent_status`, 'ok'),
    [`button.${OBJ}_manual_drying`]: ent(`button.${OBJ}_manual_drying`, 'unknown'),
    [`button.${OBJ}_self_clean`]: ent(`button.${OBJ}_self_clean`, 'unknown'),
    [`button.${OBJ}_start_auto_empty`]: ent(`button.${OBJ}_start_auto_empty`, 'unknown'),
    [`switch.${OBJ}_silent_drying`]: ent(`switch.${OBJ}_silent_drying`, 'off'),
    [`switch.${OBJ}_auto_drying`]: ent(`switch.${OBJ}_auto_drying`, 'on'),
    ...overrides,
  };
  return {
    states,
    connection: { connected: true },
    callService: async (domain: string, service: string, data: any) => {
      calls.push({ domain, service, data });
    },
  };
}

function mountCard(hass: any, config: Record<string, any> = { entity: VAC, name: 'Mova Z60' }) {
  const card = new FlatwhiteVacuumDockCard();
  card.setConfig(config as any);
  card.hass = hass;
  document.body.append(card);
  return card;
}

describe('FlatwhiteVacuumDockCard', () => {
  test('Map and Vacuum tabs; the Vacuum tab holds settings and dock controls', () => {
    const card = mountCard(makeHass());
    const tabs = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tab-switch .tab')];
    const panes = [...card.shadowRoot!.querySelectorAll<HTMLElement>('.tab-pane')];
    expect(tabs.map((t) => t.dataset.tab)).toEqual(['map', 'vacuum']);
    expect(panes.map((p) => p.hidden)).toEqual([false, true]);
    tabs[1].click();
    expect(panes.map((p) => p.hidden)).toEqual([true, false]);
    expect(panes[1].querySelector('.modes')).not.toBeNull();
    expect(panes[1].querySelector('.dock-panel')).not.toBeNull();
  });

  test('switches back to Map automatically when cleaning starts or is running', async () => {
    const calls: any[] = [];
    const card = mountCard(makeHass({}, calls));
    const tabs = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tab-switch .tab')];
    const panes = [...card.shadowRoot!.querySelectorAll<HTMLElement>('.tab-pane')];

    tabs[1].click();
    expect(panes[1].hidden).toBe(false);

    card.hass = makeHass({ [VAC]: ent(VAC, 'cleaning', { battery_level: 87 }) }, calls);
    expect(panes.map((p) => p.hidden)).toEqual([false, true]);
    expect(tabs[0].classList.contains('active')).toBe(true);

    tabs[1].click();
    card.hass = makeHass({ [VAC]: ent(VAC, 'cleaning', { battery_level: 86 }) }, calls);
    expect(panes[1].hidden).toBe(false);

    card.hass = makeHass({ [VAC]: ent(VAC, 'docked', { battery_level: 85 }) }, calls);
    tabs[1].click();
    card.shadowRoot!.querySelector<HTMLButtonElement>('.primary')!.click();
    await Promise.resolve();
    expect(panes[0].hidden).toBe(false);
  });

  test('while the robot cleans its selects go unavailable: the last values stay, greyed out', () => {
    localStorage.clear();
    const card = mountCard(makeHass());
    const gone = (k: string) => ({ [`select.${OBJ}_${k}`]: ent(`select.${OBJ}_${k}`, 'unavailable', { options: ['unavailable'] }) });
    card.hass = makeHass({
      [VAC]: ent(VAC, 'cleaning', { battery_level: 80 }),
      ...gone('cleaning_mode'), ...gone('suction_level'), ...gone('mop_pad_humidity'), ...gone('cleaning_route'),
    });
    const modes = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.mode')];
    expect(modes.filter((m) => !m.hidden).length).toBe(4);
    expect(modes.find((m) => m.classList.contains('selected'))!.textContent).toBe('Both');
    expect(modes.every((m) => m.disabled)).toBe(true);
    const tiles = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.setting')];
    expect(tiles.map((t) => t.querySelector('.setting-value')!.textContent)).toEqual(['Standard', 'Moist', 'Standard']);
    expect(tiles.every((t) => t.disabled)).toBe(true);
  });

  test('unavailable selects keep every mode and setting on screen, disabled', () => {
    const card = mountCard(makeHass({
      [`select.${OBJ}_cleaning_mode`]: ent(`select.${OBJ}_cleaning_mode`, 'unavailable', { options: ['unavailable'] }),
      [`select.${OBJ}_suction_level`]: ent(`select.${OBJ}_suction_level`, 'unavailable'),
      [`select.${OBJ}_mop_pad_humidity`]: ent(`select.${OBJ}_mop_pad_humidity`, 'unavailable'),
      [`select.${OBJ}_cleaning_route`]: ent(`select.${OBJ}_cleaning_route`, 'unavailable'),
    }));
    const modes = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.mode')];
    const settings = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.setting')];
    expect(modes.length).toBe(4);
    expect(modes.every((m) => !m.hidden && m.disabled)).toBe(true);
    expect(settings.length).toBe(3);
    expect(settings.every((b) => !b.hidden && b.disabled)).toBe(true);
    expect(card.shadowRoot!.querySelector<HTMLElement>('.settings')!.hidden).toBe(false);
  });

  test('renders room pills and starts targeted room clean', async () => {
    const calls: any[] = [];
    const card = mountCard(makeHass({}, calls));
    const pills = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.room')];
    expect(pills.map((p) => p.textContent)).toEqual(['Kitchen', 'Hallway', 'Bathroom']);

    pills[0].click(); // Kitchen
    pills[2].click(); // Bathroom
    const primary = card.shadowRoot!.querySelector<HTMLButtonElement>('.primary')!;
    expect(primary.textContent).toContain('Clean 2 rooms');

    primary.click();
    await Promise.resolve();
    expect(calls).toEqual([{
      domain: 'dreame_vacuum',
      service: 'vacuum_clean_segment',
      data: { entity_id: VAC, segments: [1, 3] },
    }]);
  });

  test('opens inline setting drawer on Vacuum tab for one-tap selection', async () => {
    const calls: any[] = [];
    const card = mountCard(makeHass({}, calls));
    card.shadowRoot!.querySelector<HTMLButtonElement>('[data-tab="vacuum"]')!.click();

    const drawer = card.shadowRoot!.querySelector<HTMLElement>('.setting-drawer')!;
    expect(drawer.hidden).toBe(true);

    const suctionBtn = card.shadowRoot!.querySelector<HTMLButtonElement>('.setting')!;
    suctionBtn.click();
    expect(drawer.hidden).toBe(false);
    const opts = [...drawer.querySelectorAll<HTMLButtonElement>('.opt')];
    expect(opts.map((o) => o.textContent)).toEqual(['Quiet', 'Standard', 'Strong', 'Turbo']);

    opts[3].click(); // Turbo in 1 tap
    await Promise.resolve();
    expect(calls).toEqual([{
      domain: 'select',
      service: 'select_option',
      data: { entity_id: `select.${OBJ}_suction_level`, option: 'turbo' },
    }]);
    expect(drawer.hidden).toBe(true);
  });

  test('triggers manual mop drying, wash mop, empty bin, and silent dry toggle on Dock tab', async () => {
    const calls: any[] = [];
    const card = mountCard(makeHass({}, calls));
    card.shadowRoot!.querySelector<HTMLButtonElement>('[data-tab="vacuum"]')!.click();

    const dryBtn = card.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="dry"]')!;
    const washBtn = card.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="wash"]')!;
    const emptyBtn = card.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="empty"]')!;
    expect(dryBtn.textContent).toContain('Dry mop');
    expect(washBtn.textContent).toContain('Wash mop');
    expect(emptyBtn.textContent).toContain('Empty bin');

    dryBtn.click();
    await Promise.resolve();
    washBtn.click();
    await Promise.resolve();
    emptyBtn.click();
    await Promise.resolve();

    const silentToggle = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.dock-toggle')]
      .find((b) => b.textContent?.includes('Silent dry'))!;
    silentToggle.click();
    await Promise.resolve();

    expect(calls).toEqual([
      { domain: 'button', service: 'press', data: { entity_id: `button.${OBJ}_manual_drying` } },
      { domain: 'button', service: 'press', data: { entity_id: `button.${OBJ}_self_clean` } },
      { domain: 'button', service: 'press', data: { entity_id: `button.${OBJ}_start_auto_empty` } },
      { domain: 'switch', service: 'turn_on', data: { entity_id: `switch.${OBJ}_silent_drying` } },
    ]);
  });

  test('displays active drying progress, time left, tank alerts, and Dock activity dot', () => {
    const card = mountCard(makeHass({
      [`sensor.${OBJ}_self_wash_base_status`]: ent(`sensor.${OBJ}_self_wash_base_status`, 'drying'),
      [`sensor.${OBJ}_drying_progress`]: ent(`sensor.${OBJ}_drying_progress`, '45'),
      [`sensor.${OBJ}_drying_left`]: ent(`sensor.${OBJ}_drying_left`, '82'),
      [`sensor.${OBJ}_clean_water_tank_status`]: ent(`sensor.${OBJ}_clean_water_tank_status`, 'low'),
      [`sensor.${OBJ}_dirty_water_tank_status`]: ent(`sensor.${OBJ}_dirty_water_tank_status`, 'full'),
    }));

    expect(card.shadowRoot!.querySelector('[data-tab="vacuum"]')!.classList.contains('active')).toBe(true);
    expect(card.shadowRoot!.querySelector('.status')!.textContent).toContain('Drying mop (45%)');
    expect(card.shadowRoot!.querySelector('.dock-state')!.textContent).toBe('Drying · 45% · 82 min');
    const prog = card.shadowRoot!.querySelector<HTMLElement>('.dock-progress')!;
    expect(prog.hidden).toBe(false);
    expect(card.shadowRoot!.querySelector<HTMLElement>('.dock-progress-fill')!.style.width).toBe('45%');

    const alerts = [...card.shadowRoot!.querySelectorAll('.dock-alert')].map((a) => a.textContent);
    expect(alerts).toEqual(['Clean water: Low', 'Dirty water: Full']);

    const dryBtn = card.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="dry"]')!;
    expect(dryBtn.classList.contains('active')).toBe(true);
    expect(dryBtn.textContent).toContain('Stop drying');
  });

  test('action bar sits outside the tab panes, so every tab keeps its buttons', () => {
    const card = mountCard(makeHass());
    const actions = card.shadowRoot!.querySelector<HTMLElement>('.actions')!;
    expect(actions.closest('.tab-pane')).toBeNull();
    expect(actions.closest('.panes')).toBeNull();
    for (const tab of ['map', 'vacuum']) {
      card.shadowRoot!.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
      expect(actions.hidden).toBe(false);
      expect(card.shadowRoot!.querySelector<HTMLElement>('.primary')!.hidden).toBe(false);
    }
  });

  test('during a run the Vacuum tab shows live stats, a Pause button and Stop & dock', async () => {
    const calls: any[] = [];
    const card = mountCard(makeHass({
      [VAC]: ent(VAC, 'cleaning', { battery_level: 80, rooms: "[{'id': 1, 'name': 'Kitchen'}]" }),
      [`sensor.${OBJ}_current_room`]: ent(`sensor.${OBJ}_current_room`, 'Kitchen'),
      [`sensor.${OBJ}_cleaned_area`]: ent(`sensor.${OBJ}_cleaned_area`, '12'),
      [`sensor.${OBJ}_cleaning_time`]: ent(`sensor.${OBJ}_cleaning_time`, '14'),
    }, calls));
    card.shadowRoot!.querySelector<HTMLButtonElement>('[data-tab="vacuum"]')!.click();

    const stats = card.shadowRoot!.querySelector<HTMLElement>('.stats')!;
    expect(stats.hidden).toBe(false);
    expect([...stats.querySelectorAll('.stat-value')].map((v) => v.textContent)).toEqual(['Kitchen', '12 m²', '14 min']);
    expect(card.shadowRoot!.querySelector('.note')!.textContent).toBe('Locked while cleaning');

    const primary = card.shadowRoot!.querySelector<HTMLButtonElement>('.primary')!;
    const dock = card.shadowRoot!.querySelector<HTMLButtonElement>('.secondary')!;
    expect(primary.textContent).toContain('Pause');
    expect(dock.hidden).toBe(false);
    expect(dock.textContent).toContain('Stop & dock');
    dock.click();
    await Promise.resolve();
    expect(calls).toEqual([{ domain: 'vacuum', service: 'return_to_base', data: { entity_id: VAC } }]);
  });

  test('docked: Clean all fills the bar and Dock is not offered; returning shows Heading home', () => {
    const card = mountCard(makeHass());
    const dock = card.shadowRoot!.querySelector<HTMLButtonElement>('.secondary')!;
    const bar = card.shadowRoot!.querySelector<HTMLElement>('.actions')!;
    expect(dock.hidden).toBe(true);
    expect(bar.classList.contains('solo')).toBe(true);
    expect(card.shadowRoot!.querySelector<HTMLElement>('.stats')!.hidden).toBe(true);

    card.hass = makeHass({ [VAC]: ent(VAC, 'returning', { battery_level: 60 }) });
    const primary = card.shadowRoot!.querySelector<HTMLButtonElement>('.primary')!;
    expect(primary.textContent).toContain('Heading home');
    expect(primary.disabled).toBe(true);

    card.hass = makeHass({ [VAC]: ent(VAC, 'paused', { battery_level: 60 }) });
    expect(primary.textContent).toContain('Resume');
    expect(dock.hidden).toBe(false);
    expect(dock.textContent).toContain('Stop & dock');
  });

  test('map hint follows the run and Clear lives on the map', () => {
    const card = mountCard(makeHass());
    const hint = card.shadowRoot!.querySelector<HTMLElement>('.map .hint')!;
    const clear = card.shadowRoot!.querySelector<HTMLButtonElement>('.map .clear')!;
    expect(hint.textContent).toBe('Tap rooms to clean');
    expect(clear.hidden).toBe(true);
    card.shadowRoot!.querySelectorAll<HTMLButtonElement>('.room')[1].click();
    expect(hint.textContent).toBe('Hallway');
    expect(clear.hidden).toBe(false);
    clear.click();
    expect(hint.textContent).toBe('Tap rooms to clean');
    card.hass = makeHass({ [VAC]: ent(VAC, 'cleaning', { battery_level: 70 }), [`sensor.${OBJ}_current_room`]: ent(`sensor.${OBJ}_current_room`, 'Hallway') });
    expect(hint.textContent).toBe('Cleaning Hallway');
  });

  test('identical update touches zero DOM nodes', () => {
    const hass = makeHass();
    const card = mountCard(hass);
    const mo = new MutationObserver(() => {});
    mo.observe(card.shadowRoot!, { childList: true, subtree: true, characterData: true });
    card.hass = makeHass();
    const records = mo.takeRecords();
    mo.disconnect();
    expect(records.length).toBe(0);
  });

  test('home card mounts flatwhite-vacuum-dock-card when vacuum_layout is dock', () => {
    const home = new FlatwhiteHomeCard();
    home.setConfig({
      vacuum: VAC,
      vacuum_layout: 'dock',
      rooms: [{ id: 'studio', name: 'Studio', icon: 'mdi:desk' }],
    } as any);
    home.hass = makeHass() as any;
    document.body.append(home);
    expect(home.shadowRoot!.querySelector('flatwhite-vacuum-dock-card')).not.toBeNull();
    expect(home.shadowRoot!.querySelector('flatwhite-vacuum-card')).toBeNull();
  });
});

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/lovelace/0' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

// Registered here: src/index defines the cards only the first time it loads, and another test file may have loaded it.
const { FlatwhiteHomeCard } = await import('../src/home');
if (!customElements.get('flatwhite-home-card')) customElements.define('flatwhite-home-card', FlatwhiteHomeCard);
const { FlatwhiteCoffeeCard } = await import('../src/coffee');
if (!customElements.get('flatwhite-coffee-card')) customElements.define('flatwhite-coffee-card', FlatwhiteCoffeeCard);

const entity = (entity_id: string, state: string, attributes = {}) => ({ entity_id, state, attributes });
/** The local date `days` ago at 09:00, as an input_datetime writes it. */
const ago = (days: number) => {
  const d = new Date(); d.setDate(d.getDate() - days);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 09:00:00`;
};

/** The home card with one weekly task, done `daysAgo` days ago; `pill` and a season as given. */
function home(daysAgo: number, task: Record<string, unknown> = {}, season?: 'on' | 'off') {
  const states: Record<string, any> = {
    'input_datetime.toothbrush': entity('input_datetime.toothbrush', ago(daysAgo)),
    'sun.sun': entity('sun.sun', 'above_horizon', { azimuth: 180, elevation: 10 }),
  };
  if (season) states['binary_sensor.season'] = entity('binary_sensor.season', season);
  const hass: any = {
    states, entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: false }, user: { is_admin: false },
    config: { latitude: 53.16, longitude: 8.24 }, locale: { language: 'en-GB' },
    connection: { connected: true }, callWS: async () => ({}), callService: async () => {},
  };
  const card = document.createElement('flatwhite-home-card') as any;
  card.setConfig({ discover: false, maintenance: { tasks: [{ name: 'Toothbrush', last_done: 'input_datetime.toothbrush', every_days: 7, icon: 'mdi:toothbrush', pill: true, ...task }] } });
  document.body.append(card);
  card.hass = hass;
  const pill = () => card.shadowRoot.querySelector('[data-key="task:Toothbrush"]') as HTMLElement | null;
  return { card, hass, pill };
}

describe('Maintenance tasks as pills in Happening now', () => {
  test('due today: a pill that says so', () => {
    const { pill } = home(7);
    expect(pill()).not.toBeNull();
    expect(pill()!.textContent).toContain('Toothbrush');
    expect(pill()!.textContent).toContain('Due today');
    expect(pill()!.classList.contains('attention')).toBe(false);
  });

  test('overdue: the pill counts the days, red like Needs attention, without the glow', () => {
    const { pill } = home(10);
    expect(pill()!.textContent).toContain('Overdue 3 days');
    expect(pill()!.classList.contains('tone-red')).toBe(true);
    expect(pill()!.classList.contains('attention')).toBe(false);
  });

  test('one day overdue says "day", not "days"', () => {
    const { pill } = home(8);
    expect(pill()!.textContent).toContain('Overdue 1 day');
  });

  test('not due yet: no pill', () => {
    expect(home(3).pill()).toBeNull();
  });

  test('without pill: true, a due task stays on the maintenance card only', () => {
    expect(home(10, { pill: false }).pill()).toBeNull();
  });

  test('a seasonal task shows its pill only while its season is on', () => {
    expect(home(10, { season: 'binary_sensor.season' }, 'off').pill()).toBeNull();
    expect(home(10, { season: 'binary_sensor.season' }, 'on').pill()).not.toBeNull();
  });

  test('done: the pill goes once the date moves on', () => {
    const { card, hass, pill } = home(10);
    expect(pill()).not.toBeNull();
    // As Home Assistant sends it: a new hass with a new states object (the card skips an update that looks unchanged).
    card.hass = { ...hass, states: { ...hass.states, 'input_datetime.toothbrush': entity('input_datetime.toothbrush', ago(0)) } };
    // A leaving pill fades out first; it no longer carries its key.
    expect(pill()).toBeNull();
  });
});

describe('The coffee pill in maintenance mode', () => {
  function coffeeHome(mode: 'on' | 'off', machine: 'on' | 'off' = 'on') {
    const states: Record<string, any> = {
      'switch.espresso': entity('switch.espresso', machine, { friendly_name: 'Linea Micra' }),
      'input_boolean.coffee_mode': { ...entity('input_boolean.coffee_mode', mode), last_changed: new Date().toISOString() },
      'input_datetime.coffee': entity('input_datetime.coffee', ago(2)),
      'sun.sun': entity('sun.sun', 'above_horizon', { azimuth: 180, elevation: 10 }),
    };
    const hass: any = {
      states, entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: false }, user: { is_admin: false },
      config: { latitude: 53.16, longitude: 8.24 }, locale: { language: 'en-GB' },
      connection: { connected: true }, callWS: async (m: any) => (String(m?.type).endsWith('/list') ? [] : {}), callService: async () => {},
    };
    const card = document.createElement('flatwhite-home-card') as any;
    card.setConfig({ discover: false, coffee: { entity: 'switch.espresso' }, maintenance: { tasks: [{ name: 'Coffee machine', last_done: 'input_datetime.coffee', every_days: 7, mode: 'input_boolean.coffee_mode', turn_on: 'switch.espresso', turn_off: 'switch.espresso' }] } });
    document.body.append(card);
    card.hass = hass;
    return { card, hass, pill: () => card.shadowRoot.querySelector('[data-key="coffee"]') as HTMLElement | null };
  }

  test('on: the pill says Maintenance mode, its wrench pulses, and a tap leads to the maintenance card', () => {
    const { pill } = coffeeHome('on');
    expect(pill()!.textContent).toContain('Maintenance mode');
    // Just switched on: the coffee pill's own words for it.
    expect(pill()!.textContent).toContain('Starting up');
    const badge = pill()!.querySelector('.activity-icon')!;
    expect(badge.classList.contains('pulse')).toBe(true);
    expect(badge.querySelector('ha-icon')?.getAttribute('icon')).toBe('mdi:wrench');
  });

  test('on, the machine not on yet right after the tap: says it is being switched on', () => {
    const { pill } = coffeeHome('on', 'off');
    expect(pill()!.textContent).toContain('Switching the machine on');
  });

  test('off: the usual coffee pill, no pulse', () => {
    const { pill } = coffeeHome('off');
    if (pill()) {
      expect(pill()!.textContent).not.toContain('Maintenance mode');
      expect(pill()!.querySelector('.activity-icon')!.classList.contains('pulse')).toBe(false);
    }
  });
});

describe('A task\'s question pill (ask), e.g. cleaned before storing?', () => {
  function asking(when: 'on' | 'off') {
    const calls: unknown[][] = [];
    const hass: any = {
      states: {
        'input_datetime.cleaned': entity('input_datetime.cleaned', ago(3)),
        'input_boolean.ask': entity('input_boolean.ask', when),
        'sun.sun': entity('sun.sun', 'above_horizon', { azimuth: 180, elevation: 10 }),
      },
      entities: {}, devices: {}, areas: {}, floors: {}, themes: { darkMode: false }, user: { is_admin: false },
      config: { latitude: 53.16, longitude: 8.24 }, locale: { language: 'en-GB' },
      connection: { connected: true }, callWS: async () => ({}), callService: async (...a: unknown[]) => { calls.push(a); },
    };
    const card = document.createElement('flatwhite-home-card') as any;
    card.setConfig({ discover: false, maintenance: { tasks: [{ name: 'Clean humidifiers', last_done: 'input_datetime.cleaned', every_days: 7, ask: { when: 'input_boolean.ask', question: 'Cleaned before storing?' } }] } });
    document.body.append(card);
    card.hass = hass;
    const pill = () => card.shadowRoot.querySelector('[data-key="ask:Clean humidifiers"]') as HTMLElement | null;
    const buttons = () => [...pill()!.querySelectorAll<HTMLButtonElement>('.activity-control')];
    return { pill, buttons, calls };
  }

  test('asks while its switch is on, with ✓ and ✗', () => {
    const { pill, buttons } = asking('on');
    expect(pill()!.textContent).toContain('Cleaned before storing?');
    expect(pill()!.textContent).toContain('Clean humidifiers');
    expect(buttons().map(b => b.getAttribute('aria-label'))).toEqual(['Yes, done: the full 7 days from the next use', 'No: keep the countdown']);
  });

  test('✓ marks the task done now and closes the question', () => {
    const { buttons, calls } = asking('on');
    const before = Math.floor(Date.now() / 1000);
    buttons()[0].click();
    expect(calls[0][0]).toBe('input_datetime');
    expect(calls[0][1]).toBe('set_datetime');
    expect((calls[0][2] as any).entity_id).toBe('input_datetime.cleaned');
    expect((calls[0][2] as any).timestamp).toBeGreaterThanOrEqual(before);
    expect(calls[1]).toEqual(['input_boolean', 'turn_off', { entity_id: 'input_boolean.ask' }]);
  });

  test('✗ only closes the question: the countdown stays', () => {
    const { buttons, calls } = asking('on');
    buttons()[1].click();
    expect(calls).toEqual([['input_boolean', 'turn_off', { entity_id: 'input_boolean.ask' }]]);
  });

  test('no question while its switch is off', () => {
    expect(asking('off').pill()).toBeNull();
  });
});

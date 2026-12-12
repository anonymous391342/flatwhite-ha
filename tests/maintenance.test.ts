import { afterAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());

const { taskDue, FlatwhiteMaintenanceCard } = await import('../src/maintenance');

// A local date and time (the tests' clock runs in its own time zone; taskDue reads the helper's date as local).
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('maintenance tasks', () => {
  test('a weekly task is due seven days after the day it was done', () => {
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 12))?.days).toBe(0);
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 11))?.days).toBe(1);
    expect(taskDue('2026-12-05 07:30:00', 7, at(2026, 12, 14))?.days).toBe(-2);
  });

  test('done a day late, the next one moves a day later too', () => {
    // Usually Thursday; done on Friday, the next is the Friday after.
    const due = taskDue('2026-12-11 21:10:00', 7, at(2026, 12, 12));
    expect(due?.days).toBe(6);
    expect(due?.due.getDay()).toBe(5);
  });

  test('counts calendar days, not hours: done late in the evening, due any time that day a week on', () => {
    expect(taskDue('2026-12-05 23:59:00', 7, at(2026, 12, 12, 0))?.days).toBe(0);
    expect(taskDue('2026-12-05 00:01:00', 7, at(2026, 12, 12, 23))?.days).toBe(0);
  });

  test('crosses months and years', () => {
    expect(taskDue('2026-12-28 10:00:00', 7, at(2027, 1, 4))?.days).toBe(0);
  });

  test('a helper with no date yet has no due day', () => {
    expect(taskDue('unknown', 7)).toBeUndefined();
    expect(taskDue(undefined, 7)).toBeUndefined();
  });
});

describe('seasonal tasks', () => {
  // The card in a fake page: only the states it reads. Today is 12 December (local).
  const setup = async (last: string, season: 'on' | 'off') => {
    if (!customElements.get('flatwhite-maintenance-card')) customElements.define('flatwhite-maintenance-card', FlatwhiteMaintenanceCard);
    const card = document.createElement('flatwhite-maintenance-card') as any;
    card.setConfig({ tasks: [{ name: 'Flea & tick', last_done: 'input_datetime.flea', every_days: 21, lasts: { ticks: 21, fleas: 30 }, season: 'binary_sensor.tick_season', off_season: 'too cold' }] });
    document.body.append(card);
    const e = (entity_id: string, state: string) => ({ entity_id, state, attributes: {} });
    card.hass = { states: { 'input_datetime.flea': e('input_datetime.flea', last), 'binary_sensor.tick_season': e('binary_sensor.tick_season', season) }, entities: {}, devices: {}, areas: {}, callService: async () => {} };
    const row = card.shadowRoot.querySelector('[data-id="input_datetime.flea"]');
    return { section: row?.closest('section')?.className as string, sub: row?.querySelector('.item-sub')?.textContent as string, card };
  };
  const today = new Date();
  const ago = (days: number) => { const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days, 9); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 09:00:00`; };

  test('out of season, an expired treatment waits under Keep in mind instead of turning red', async () => {
    const { section, sub, card } = await setup(ago(25), 'off');
    expect(section).toContain('mind');
    expect(sub).toContain('Ticks ran out');
    expect(sub).toContain('fleas until');
    expect(sub).toContain('too cold');
    card.remove();
  });

  test('in season, the same treatment needs attention', async () => {
    const { section, card } = await setup(ago(25), 'on');
    expect(section).toContain('urgent');
    card.remove();
  });

  test('still protected, it is all good either way', async () => {
    const { section, card } = await setup(ago(3), 'on');
    expect(section).toContain('fine');
    card.remove();
  });
});

describe('a task with a mode (the coffee machine\'s maintenance mode)', () => {
  const setup = async (mode: 'on' | 'off') => {
    if (!customElements.get('flatwhite-maintenance-card')) customElements.define('flatwhite-maintenance-card', FlatwhiteMaintenanceCard);
    const card = document.createElement('flatwhite-maintenance-card') as any;
    card.setConfig({ tasks: [{ name: 'Coffee machine', last_done: 'input_datetime.coffee', every_days: 7, mode: 'input_boolean.coffee_mode', turn_on: 'switch.coffee', turn_off: 'switch.coffee' }] });
    document.body.append(card);
    const calls: unknown[][] = [];
    const e = (entity_id: string, state: string) => ({ entity_id, state, attributes: {} });
    const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
    const last = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate() - 0)} 08:00:00`;
    card.hass = { states: { 'input_datetime.coffee': e('input_datetime.coffee', last), 'input_boolean.coffee_mode': e('input_boolean.coffee_mode', mode), 'switch.coffee': e('switch.coffee', 'on') }, entities: {}, devices: {}, areas: {}, callService: async (...a: unknown[]) => { calls.push(a); } };
    const row = card.shadowRoot.querySelector('[data-id="input_datetime.coffee"]') as HTMLElement;
    const shown = () => [...row.querySelectorAll<HTMLButtonElement>('.action')].filter(b => !b.hidden).map(b => b.textContent);
    return { card, row, calls, shown };
  };

  test('off: only the Maintenance mode button shows (no Done before it), and one tap turns the mode and the machine on', async () => {
    const { card, row, calls, shown } = await setup('off');
    expect(shown()).toEqual(['Maintenance mode']);
    row.querySelector<HTMLButtonElement>('.action.extra')!.click();
    await new Promise(r => setTimeout(r, 0));
    // The machine first (the slow one), then the mode.
    expect(calls).toEqual([['homeassistant', 'turn_on', { entity_id: 'switch.coffee' }], ['input_boolean', 'turn_on', { entity_id: 'input_boolean.coffee_mode' }]]);
    card.remove();
  });

  test('on: the row stays under Needs attention with Done showing; Done records the day, ends the mode, switches the machine off', async () => {
    const { card, row, calls, shown } = await setup('on');
    expect(row.closest('section')?.className).toContain('urgent');
    expect(row.className).toContain('active');
    expect(row.querySelector('.item-sub')?.textContent).toContain('Maintenance mode on');
    expect(shown()).toEqual(['Done']);
    const done = row.querySelector<HTMLButtonElement>('.action:not(.extra)')!;
    done.click(); // arms ("Confirm")
    done.click(); // runs
    await new Promise(r => setTimeout(r, 0));
    expect(calls.map(c => `${c[0]}.${c[1]} ${(c[2] as { entity_id: string }).entity_id}`)).toEqual([
      'input_datetime.set_datetime input_datetime.coffee',
      'input_boolean.turn_off input_boolean.coffee_mode',
      'homeassistant.turn_off switch.coffee',
    ]);
    card.remove();
  });
});

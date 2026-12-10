import { describe, expect, test } from 'bun:test';
import { HassGate } from '../src/hass-gate';
import type { Entity, Hass } from '../src/types';

const entity = (state: string): Entity => ({ entity_id: '', state, attributes: {}, last_changed: '', last_updated: '' } as unknown as Entity);
const base = { entities: {}, devices: {}, areas: {}, themes: { darkMode: false } } as unknown as Omit<Hass, 'states'>;
/** Home Assistant's way: a new hass and a new states object, unchanged entities kept as the same objects. */
const next = (hass: Hass, changes: Record<string, Entity | undefined>, top: Partial<Hass> = {}): Hass => {
  const states = { ...hass.states };
  for (const [id, e] of Object.entries(changes)) if (e) states[id] = e; else delete states[id];
  return { ...hass, ...top, states };
};

describe('HassGate', () => {
  const first = (): Hass => ({ ...base, states: { 'humidifier.bedroom': entity('on'), 'sensor.cat_distance': entity('2.5') } } as Hass);

  test('the first update always goes through', () => {
    expect(new HassGate().offer(first())).toBeDefined();
  });

  test('skips changes to entities the page never read, passes changes to ones it did', () => {
    const gate = new HassGate();
    let hass = first();
    const shown = gate.offer(hass)!;
    expect(shown.states['humidifier.bedroom'].state).toBe('on');
    hass = next(hass, { 'sensor.cat_distance': entity('2.8') });
    expect(gate.offer(hass)).toBeUndefined();
    hass = next(hass, { 'humidifier.bedroom': entity('off') });
    expect(gate.offer(hass)).toBeDefined();
  });

  test('reads through a skipped update still see the latest state', () => {
    const gate = new HassGate();
    let hass = first();
    const shown = gate.offer(hass)!;
    hass = next(hass, { 'sensor.cat_distance': entity('3.1') });
    expect(gate.offer(hass)).toBeUndefined();
    expect(shown.states['sensor.cat_distance'].state).toBe('3.1');
    // …and from then on that entity counts as shown.
    expect(gate.offer(next(hass, { 'sensor.cat_distance': entity('3.4') }))).toBeDefined();
  });

  test('listing entity ids does not count as reading them', () => {
    const gate = new HassGate();
    let hass = first();
    const shown = gate.offer(hass)!;
    expect(Object.keys(shown.states)).toEqual(['humidifier.bedroom', 'sensor.cat_distance']);
    expect(gate.watched.size).toBe(0);
    hass = next(hass, { 'sensor.cat_distance': entity('9') });
    expect(gate.offer(hass)).toBeUndefined();
  });

  test('added or removed entities go through', () => {
    const gate = new HassGate();
    let hass = first();
    gate.offer(hass);
    hass = next(hass, { 'light.new': entity('on') });
    expect(gate.offer(hass)).toBeDefined();
    hass = next(hass, { 'light.new': undefined });
    expect(gate.offer(hass)).toBeDefined();
  });

  test('a change outside the states (theme, registries) goes through', () => {
    const gate = new HassGate();
    let hass = first();
    gate.offer(hass);
    hass = next(hass, {}, { themes: { darkMode: true } } as Partial<Hass>);
    expect(gate.offer(hass)).toBeDefined();
    hass = next(hass, {}, { entities: {} });
    expect(gate.offer(hass)).toBeDefined();
  });

  test('the raw hass is the newest one, unwrapped, and reading it is not tracked', () => {
    const gate = new HassGate();
    const hass = first();
    gate.offer(hass);
    expect(gate.raw).toBe(hass);
    void gate.raw!.states['sensor.cat_distance'];
    expect(gate.watched.has('sensor.cat_distance')).toBe(false);
  });
});

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Hass } from '../src/types';

GlobalRegistrator.register({ url: 'http://localhost/' });
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

const { FlatwhitePurifierCard, vocIndexBand, vocIndexNeedle } = await import('../src/purifier');
customElements.define('flatwhite-purifier-card-test', FlatwhitePurifierCard);
const entity = (id: string, state: string, attributes: Record<string, unknown> = {}) => ({
  entity_id: id,
  state,
  attributes,
});

describe('purifier card', () => {
  test('lights the blue best-quality band at zero and shows the fan percentage slider', () => {
    const calls: unknown[][] = [];
    const fan = 'fan.bedroom_air_purifier';
    const card = document.createElement('flatwhite-purifier-card-test') as InstanceType<typeof FlatwhitePurifierCard>;
    card.setConfig({ fan });
    card.hass = {
      states: {
        [fan]: entity(fan, 'on', {
          percentage: 40,
          percentage_step: 1,
          preset_mode: 'manual_fan',
          preset_modes: ['manual_fan', 'auto', 'night'],
        }),
        'sensor.bedroom_air_purifier_pm_2_5': entity('sensor.bedroom_air_purifier_pm_2_5', '0'),
        'sensor.bedroom_air_purifier_voc': entity('sensor.bedroom_air_purifier_voc', '126'),
      },
      connection: { connected: true },
      callService: async (...args: unknown[]) => { calls.push(args); },
    } as Hass;
    document.body.append(card);

    const root = card.shadowRoot!;
    expect(root.querySelectorAll('.pm25-quality .bands .band')).toHaveLength(5);
    expect(root.querySelectorAll('.tvoc-quality .bands .band')).toHaveLength(5);
    expect(root.querySelector('.value')?.textContent).toBe('0');
    expect(root.querySelector('.band[data-tone="best"]')?.classList.contains('lit')).toBe(true);
    expect(root.querySelector('.voc-value')?.textContent).toBe('126');
    expect(root.querySelector('.voc-caption')?.textContent).toBe('VOC Index');
    expect(root.querySelector('.tvoc-quality')?.getAttribute('aria-label')).toBe('VOC Index: Excellent, 126');
    expect(root.querySelector('.tvoc-quality .band[data-tone="best"]')?.classList.contains('lit')).toBe(true);
    const range = root.querySelector<HTMLInputElement>('.percentage-range')!;
    expect(range.value).toBe('40');
    expect(root.querySelector('.percentage-value')?.textContent).toBe('40%');

    range.value = '60';
    range.dispatchEvent(new Event('change'));
    expect(calls).toEqual([['fan', 'set_percentage', { entity_id: fan, percentage: 60 }]]);
  });

  test('uses the requested VOC Index ranges and caps the needle above 500', () => {
    expect([0, 150, 151, 275, 276, 375, 376, 450, 451, 500, 700].map((value) => vocIndexBand(value)?.tone))
      .toEqual(['best', 'best', 'good', 'good', 'fair', 'fair', 'poor', 'poor', 'bad', 'bad', 'bad']);
    expect(vocIndexNeedle(700)).toBe(100);
    expect(vocIndexBand(-1)).toBeUndefined();
  });
});

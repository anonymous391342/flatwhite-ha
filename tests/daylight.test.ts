import { describe, expect, test } from 'bun:test';
import { daylight, glowPosition, kelvinToRgb, skyPalette, solarPosition, sunFromClock } from '../src/daylight';

const warmth = (hex: string) => parseInt(hex.slice(1, 3), 16) - parseInt(hex.slice(5, 7), 16);

describe('daylight', () => {
  test('east is on the left, south at the top, west on the right', () => {
    expect(daylight({ azimuth: 100, elevation: 5 }).dir.x).toBeLessThan(-0.5);
    expect(Math.abs(daylight({ azimuth: 180, elevation: 15 }).dir.x)).toBeLessThan(0.01);
    expect(daylight({ azimuth: 260, elevation: 5 }).dir.x).toBeGreaterThan(0.5);
  });

  test('the sun is always above, and the higher it stands the more from above it shines', () => {
    const low = daylight({ azimuth: 120, elevation: 2 }).dir, high = daylight({ azimuth: 120, elevation: 45 }).dir;
    expect(low.y).toBeLessThan(0);
    expect(high.y).toBeLessThan(low.y);
    expect(Math.hypot(high.x, high.y)).toBeCloseTo(1, 5);
  });

  test('colour follows the elevation: orange at the horizon, warm low, near white high, cool at night', () => {
    const sunrise = daylight({ azimuth: 120, elevation: 0.5 });
    const golden = daylight({ azimuth: 130, elevation: 8 });
    const noon = daylight({ azimuth: 180, elevation: 60 });
    const night = daylight({ azimuth: 0, elevation: -30 });
    expect(warmth(sunrise.color)).toBeGreaterThan(warmth(golden.color));
    expect(warmth(golden.color)).toBeGreaterThan(warmth(noon.color));
    expect(warmth(night.color)).toBeLessThan(0);
    expect([sunrise.phase, golden.phase, noon.phase, night.phase]).toEqual(['sunrise', 'golden hour', 'daylight', 'night']);
  });

  test('sunrise and sunset are told apart by the side the sun is on', () => {
    expect(daylight({ azimuth: 128, elevation: -1 }).phase).toBe('sunrise');
    expect(daylight({ azimuth: 232, elevation: -1 }).phase).toBe('sunset');
    expect(daylight({ azimuth: 128, elevation: -5 }).phase).toBe('blue hour');
  });

  test('the glow is strongest when the sun is low', () => {
    expect(daylight({ azimuth: 120, elevation: 1 }).glow).toBeGreaterThan(daylight({ azimuth: 180, elevation: 50 }).glow);
  });

  test('kelvin: candle-warm at 1900 K, near white at 6500 K', () => {
    const [r1, g1, b1] = kelvinToRgb(1900);
    expect(r1).toBe(255);
    expect(g1).toBeGreaterThan(120);
    expect(g1).toBeLessThan(145);
    expect(b1).toBeLessThan(10);
    const [r, g, b] = kelvinToRgb(6500);
    expect(Math.min(r, g, b)).toBeGreaterThan(240);
  });

  test('without sun.sun, a sun for the clock: down at night, highest in the early afternoon', () => {
    expect(sunFromClock(new Date(2026, 0, 1, 2, 0)).elevation).toBeLessThan(-6);
    expect(sunFromClock(new Date(2026, 0, 1, 13, 30)).elevation).toBeCloseTo(40, 0);
    expect(sunFromClock(new Date(2026, 0, 1, 9, 0)).azimuth).toBeLessThan(180);
  });

  test('the glow sits above the screen on the sun\'s side', () => {
    const g = glowPosition(daylight({ azimuth: 110, elevation: 4 }).dir);
    expect(parseFloat(g.x)).toBeLessThan(20);
    expect(parseFloat(g.y)).toBeLessThan(30);
  });

  test('nothing switches at once: over a whole day, minute by minute, every change is small', () => {
    const channels = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const step = (a: string, b: string) => Math.max(...channels(a).map((v, i) => Math.abs(v - channels(b)[i])));
    // Oldenburg on a winter day and a summer day.
    for (const day of [new Date(2026, 11, 10), new Date(2026, 5, 21)]) {
      let prev: { light: ReturnType<typeof daylight>; sky: string[] } | undefined;
      for (let m = 0; m <= 1440; m++) {
        const sun = solarPosition(new Date(day.getTime() + m * 60000), 53.164, 8.244);
        const light = daylight(sun), sky = skyPalette(sun);
        if (prev) {
          expect(step(prev.light.color, light.color)).toBeLessThan(12);
          expect(Math.abs(prev.light.glow - light.glow)).toBeLessThan(0.02);
          const turn = Math.abs(Math.atan2(prev.light.dir.y, prev.light.dir.x) - Math.atan2(light.dir.y, light.dir.x)) * 180 / Math.PI;
          expect(turn).toBeLessThan(4);
          sky.forEach((c, i) => expect(step(prev!.sky[i], c)).toBeLessThan(12));
          expect(Math.abs(prev.light.shadow.len - light.shadow.len)).toBeLessThan(0.05);
          expect(Math.abs(prev.light.shadow.lift - light.shadow.lift)).toBeLessThan(0.05);
        }
        prev = { light, sky };
      }
    }
  });

  test('the sky is night at night, day at noon, and dawn colours in the morning but dusk colours in the evening', () => {
    expect(skyPalette({ azimuth: 0, elevation: -30 })[4]).toBe('#07091c');
    expect(skyPalette({ azimuth: 180, elevation: 14 })[4]).toBe('#8fbff5');
    expect(skyPalette({ azimuth: 125, elevation: 1 })[0]).toBe('#ffb49a');
    expect(skyPalette({ azimuth: 235, elevation: 1 })[0]).toBe('#6a45ff');
  });

  test('shadows fall away from the sun: to the right in the morning, to the left in the evening, long when the sun is low', () => {
    const morning = daylight({ azimuth: 130, elevation: 3 }), noon = daylight({ azimuth: 180, elevation: 14 }), evening = daylight({ azimuth: 230, elevation: 3 });
    // The shadow goes the opposite way to the light: --sx is -dir.x.
    expect(-morning.dir.x).toBeGreaterThan(0.5);
    expect(-evening.dir.x).toBeLessThan(-0.5);
    expect(Math.abs(noon.dir.x)).toBeLessThan(0.01);
    expect(morning.shadow.len).toBeGreaterThan(daylight({ azimuth: 180, elevation: 60 }).shadow.len);
    expect(daylight({ azimuth: 0, elevation: -40 }).shadow.len).toBeLessThan(1);
  });
});

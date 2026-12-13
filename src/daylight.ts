/**
 * Daylight: the dashboard lit by the real sun outside.
 *
 * Home Assistant's `sun.sun` gives the sun's azimuth and elevation for the home. The dashboard is
 * treated as a window facing south: the sun rises on the left (east), stands at the top at noon
 * (south) and sets on the right (west). Low in the sky it shines in from the side, high up from
 * above. Its colour follows the elevation the way daylight does: cool moonlight at night, a blue
 * hour, a deep orange sunrise, golden hours, then near-white sun at midday.
 */
export interface SunPosition {
  /** Degrees from north, clockwise: 90 east, 180 south, 270 west. */
  azimuth: number;
  /** Degrees above the horizon; negative below it. */
  elevation: number;
}

export interface Daylight {
  /** Unit vector toward the sun on screen (y grows downward, so the sun above has y < 0). */
  dir: { x: number; y: number };
  /** Colour of the light, #rrggbb. */
  color: string;
  /** How strongly the light tints the backdrop, 0 to 1. */
  glow: number;
  /** Drop shadows: `len` scales how far they reach from the cards (a low sun casts long ones); `lift` is
   * how much of the usual straight-down offset is kept (little, so the shadow really follows the sun). */
  shadow: { len: number; lift: number };
  /** Short name for the light, for the button's tooltip. */
  phase: 'night' | 'blue hour' | 'sunrise' | 'sunset' | 'golden hour' | 'daylight';
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Eases in and out, so a change through a range starts and ends gently. */
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Colour of a black body at `kelvin` (Tanner Helland's fit, good from 1000 K to 40000 K). */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = clamp(kelvin, 1000, 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((v) => Math.round(clamp(v, 0, 255))) as [number, number, number];
}

const hex = (rgb: number[]) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const mix = (a: string, b: string, t: number) => { const x = unhex(a), y = unhex(b); return hex(x.map((v, i) => lerp(v, y[i], t))); };

const MOON = '#9db4ff';
const BLUE_HOUR = '#8f9fe6';
const HORIZON = '#ff7a59';

export function daylight(sun: SunPosition): Daylight {
  const e = sun.elevation;
  // East (90°) on the left, south (180°) at the top, west (270°) on the right.
  const side = Math.sin(((sun.azimuth - 180) * Math.PI) / 180);
  // The sun: the lower, the more from the side; at 50° and up it shines from above.
  const up = 0.25 + 0.75 * clamp((e + 6) / 56, 0, 1);
  const sunX = side * Math.sqrt(1 - up * up), sunY = -up;
  // Night: soft moonlight from high up, leaning a little toward where the sun is. Through nautical
  // twilight (-12° to -6°) the one turns into the other, so nothing swings round at once.
  const day = smooth(clamp((e + 12) / 6, 0, 1));
  const x = lerp(side * 0.3, sunX, day), y = lerp(-1, sunY, day);
  const len = Math.hypot(x, y) || 1;
  const dir = { x: x / len, y: y / len };
  const rising = side < 0;
  // Long shadows from a low sun, short ones from a high one; moonlight from above casts short soft ones.
  const sunLen = lerp(2, 0.9, smooth(clamp(e / 40, 0, 1)));
  const shadow = { len: lerp(0.7, sunLen, day), lift: lerp(0.6, lerp(0.15, 0.5, clamp(e / 50, 0, 1)), day) };

  if (e <= -6) return { dir, color: mix(MOON, BLUE_HOUR, day), glow: lerp(0.14, 0.16, day), shadow, phase: 'night' };
  if (e < 0) {
    // Civil twilight: the blue hour turns into the glow of the horizon.
    const t = (e + 6) / 6;
    return { dir, color: mix(BLUE_HOUR, HORIZON, t * t), glow: lerp(0.16, 0.34, t), shadow, phase: t < 0.5 ? 'blue hour' : rising ? 'sunrise' : 'sunset' };
  }
  // Sun up: about 1900 K at the horizon, warming to near-white (5800 K) by 35° high.
  const t = clamp(e / 35, 0, 1);
  const kelvin = lerp(1900, 5800, t ** 0.7);
  const color = e < 3 ? mix(HORIZON, hex(kelvinToRgb(kelvin)), e / 3) : hex(kelvinToRgb(kelvin));
  return { dir, color, glow: lerp(0.34, 0.1, t), shadow, phase: e < 3 ? (rising ? 'sunrise' : 'sunset') : e < 10 ? 'golden hour' : 'daylight' };
}

/** Without a `sun.sun` entity: a sun for the clock (up 7:00 to 20:00, highest at 13:30, 40°). */
export function sunFromClock(now: Date): SunPosition {
  const h = now.getHours() + now.getMinutes() / 60;
  const t = (h - 7) / 13;
  // Just outside the day the sine dips below zero, which gives a short twilight either side.
  return { azimuth: 90 + 180 * t, elevation: t < -0.05 || t > 1.05 ? -12 : 40 * Math.sin(Math.PI * t) };
}

/** Where the sun's glow sits on the backdrop, as CSS percentages of the screen. */
export function glowPosition(dir: { x: number; y: number }) {
  return { x: `${(50 + dir.x * 55).toFixed(1)}%`, y: `${(50 + dir.y * 75).toFixed(1)}%` };
}

/**
 * Where the sun stands at `date` seen from latitude/longitude (degrees, east positive): the
 * NOAA low-precision formulas, within about a degree, which is plenty for lighting. Used to play
 * a whole day back, since `sun.sun` only knows where the sun is now.
 */
export function solarPosition(date: Date, latitude: number, longitude: number): SunPosition {
  const rad = Math.PI / 180;
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0; // days since J2000
  const meanLongitude = 280.46 + 0.9856474 * n;
  const anomaly = (357.528 + 0.9856003 * n) * rad;
  const eclipticLongitude = (meanLongitude + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * rad;
  const obliquity = (23.439 - 0.0000004 * n) * rad;
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(eclipticLongitude), Math.cos(eclipticLongitude));
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(eclipticLongitude));
  const siderealDegrees = 280.46061837 + 360.98564736629 * n + longitude;
  const hourAngle = siderealDegrees * rad - rightAscension;
  const lat = latitude * rad;
  const elevation = Math.asin(Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle));
  // Measured from south toward west, then turned to the compass: from north, clockwise.
  const fromSouth = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(lat) - Math.tan(declination) * Math.cos(lat));
  return { azimuth: ((fromSouth / rad + 180) % 360 + 360) % 360, elevation: elevation / rad };
}

/** The "Time of day" backdrop's colours: four corner glows and a base, for night, dawn, day and dusk. */
const SKY = {
  night: ['#0c1030', '#3a2a7a', '#14407a', '#5a2a6e', '#07091c'],
  dawn: ['#ffb49a', '#c8a6ff', '#8fc6ff', '#ffd8a8', '#e9b8c8'],
  day: ['#5fb0ff', '#a6ecff', '#b7a0ff', '#ffd2e2', '#8fbff5'],
  dusk: ['#6a45ff', '#d04fd8', '#ff7d98', '#2f6df2', '#7b4fe0'],
};
/** Points on the way, by the sun's elevation: night until astronomical twilight ends, the colours of
 * dawn (or dusk) around sunrise (or sunset), full day from 10° up, which even a December noon reaches. */
const SKY_STOPS: [number, 'night' | 'edge' | 'day'][] = [[-12, 'night'], [1, 'edge'], [10, 'day']];

/** The backdrop's colours for where the sun is, blended continuously: the sky never changes at once. */
export function skyPalette(sun: SunPosition): string[] {
  const edge = Math.sin(((sun.azimuth - 180) * Math.PI) / 180) < 0 ? SKY.dawn : SKY.dusk;
  const at = (name: 'night' | 'edge' | 'day') => (name === 'edge' ? edge : SKY[name]);
  const e = sun.elevation;
  if (e <= SKY_STOPS[0][0]) return [...SKY.night];
  for (let i = 1; i < SKY_STOPS.length; i++) {
    const [e0, a] = SKY_STOPS[i - 1], [e1, b] = SKY_STOPS[i];
    if (e <= e1) { const t = smooth((e - e0) / (e1 - e0)); return at(a).map((c, k) => mix(c, at(b)[k], t)); }
  }
  return [...SKY.day];
}

/** Eases in and out: for transitions between two lights. */
export const ease = (t: number) => smooth(clamp(t, 0, 1));

/** A light between `a` and `b`, `t` from 0 to 1: colour mixed, direction turned, glow and shadows eased. */
export function blendDaylight(a: Daylight, b: Daylight, t: number): Daylight {
  const x = lerp(a.dir.x, b.dir.x, t), y = lerp(a.dir.y, b.dir.y, t), len = Math.hypot(x, y) || 1;
  return {
    dir: { x: x / len, y: y / len },
    color: mix(a.color, b.color, t),
    glow: lerp(a.glow, b.glow, t),
    shadow: { len: lerp(a.shadow.len, b.shadow.len, t), lift: lerp(a.shadow.lift, b.shadow.lift, t) },
    phase: t < 0.5 ? a.phase : b.phase,
  };
}

/** Sky colours between two palettes. */
/** The backdrop's colour along its top and bottom edge, for what the browser paints beyond the page (Safari's status bar and toolbar). Approximates the CSS gradients and scrim in home.css. */
export function backdropEdges(backdrop: string, dark: boolean, sky?: string[]): { top: string; bottom: string } | undefined {
  if (backdrop === 'sky') {
    if (!sky || sky.length < 5) return undefined;
    const [c1, c2, c3, c4, c0] = sky;
    const top = mix(mix(c1, c2, 0.5), c0, 0.3), bottom = mix(mix(c3, c4, 0.5), c0, 0.3);
    return dark ? { top: mix(top, '#0e0906', 0.5), bottom: mix(bottom, '#0e0906', 0.38) } : { top: mix(top, '#faf8f4', 0.34), bottom };
  }
  if (backdrop === 'coffee') return dark ? { top: '#2e1f16', bottom: '#1c110b' } : { top: '#f3e6d6', bottom: '#be946d' };
  return dark ? { top: '#2a241f', bottom: '#120e0c' } : { top: '#efece7', bottom: '#aca69d' };
}

export function blendPalette(a: string[], b: string[], t: number) { return a.map((c, i) => mix(c, b[i] ?? c, t)); }

/**
 * The maths behind the pet card's "last roaming" summary. Nothing here talks to Home Assistant:
 * the card fetches the history and hands the rows in.
 */

export interface Fix { lat: number; lon: number; t: number }
export interface Sample { t: number; v: number }
export interface Stamped { t: number; state: string }

/** One row of a Home Assistant history response (compact keys, or full ones). */
export interface HistoryRow { s?: string; state?: string; a?: Record<string, unknown>; lu?: number; last_updated?: string }

export interface SessionRaw {
  /** Live tracking switch states: unavailable means power saving. */
  sw: Stamped[];
  /** Tracker states: home, not_home. */
  tr: Stamped[];
  fixes: Fix[];
  battery: Sample[];
  activity: Sample[];
  hr: Stamped[];
}

export interface SessionInput {
  start: number;
  end: number;
  roamingNow: boolean;
  fixes: Fix[];
  battery: Sample[];
  activity: Sample[];
  heartRate: Stamped[];
  weightKg: number;
  home?: { lat: number; lon: number };
}

export interface SessionSummary {
  start: number;
  end: number;
  roamingNow: boolean;
  durationMin: number;
  distanceKm: number;
  farthestKm: number;
  farthestAt?: number;
  avgKmh: number;
  topKmh: number;
  stops: number;
  stopMin: number;
  activeMin: number;
  kcal: number;
  batteryUsed?: number;
  heartElevated: boolean;
  fixCount: number;
  route: Fix[];
}

const MIN = 60_000;
/** Two fixes further apart than this are not joined into the route or the speed. */
const MAX_GAP_MS = 15 * MIN;
/** A stop: the tracker stays within this radius for at least STOP_MIN_MS. */
const STOP_RADIUS_KM = 0.025;
const STOP_MIN_MS = 5 * MIN;
/** Energy estimate: walking-level activity (MET 3) minus resting (MET 1), per kg and hour. */
const ACTIVE_MET = 3;
const REST_MET = 1;

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.pow(Math.sin(dLon / 2), 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Sum of increases in a counter. A drop means the daily counter reset, so the new value counts in full. */
function accumulated(samples: Sample[]) {
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i].v - samples[i - 1].v;
    total += d >= 0 ? d : samples[i].v;
  }
  return total;
}

/** The samples that describe a window: the last one before it (as its starting value), then those inside it. */
export function windowed(samples: Sample[], start: number, end: number): Sample[] {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const before = sorted.filter((s) => s.t < start).pop();
  const inside = sorted.filter((s) => s.t >= start && s.t <= end);
  return before ? [before, ...inside] : inside;
}

/** Every roaming session, newest first. A session starts when live tracking comes back after power saving, and ends at the next power saving or when the tracker arrives home. */
export function findSessions(sw: Stamped[], tr: Stamped[], now: number): { start: number; end: number; roamingNow: boolean }[] {
  const out: { start: number; end: number; roamingNow: boolean }[] = [];
  for (let i = 0; i < sw.length; i++) {
    const roaming = sw[i].state === 'on' || sw[i].state === 'off';
    const afterPowerSaving = i === 0 || sw[i - 1].state === 'unavailable';
    if (!roaming || !afterPowerSaving) continue;
    const start = sw[i].t;
    const powerSaving = sw.find((r) => r.t > start && r.state === 'unavailable');
    let end = powerSaving?.t;
    // Arriving home ends it too. If the tracker was already away at the start, a return home counts.
    let left = tr.filter((r) => r.t <= start).pop()?.state === 'not_home';
    for (const r of tr) {
      if (r.t <= start) continue;
      if (r.state === 'not_home') left = true;
      if (left && r.state === 'home' && (end === undefined || r.t < end)) {
        end = r.t;
        break;
      }
    }
    out.push(end === undefined ? { start, end: now, roamingNow: true } : { start, end, roamingNow: false });
  }
  return out.reverse();
}

/** Turns the history rows of the pet's entities into the raw session data. */
export function parseSession(res: Record<string, HistoryRow[]>, p: string): SessionRaw {
  const stamp = (rows: HistoryRow[] = []): Stamped[] =>
    rows
      .map((r) => ({ t: typeof r.lu === 'number' ? r.lu * 1000 : Date.parse(r.last_updated ?? ''), state: r.s ?? r.state ?? '' }))
      .filter((r) => Number.isFinite(r.t))
      .sort((a, b) => a.t - b.t);
  const numeric = (rows: HistoryRow[] = []): Sample[] =>
    stamp(rows)
      .map((r) => ({ t: r.t, v: Number(r.state) }))
      .filter((s) => Number.isFinite(s.v));
  const trackerRows: HistoryRow[] = res[`device_tracker.${p}`] ?? [];
  const fixes: Fix[] = [];
  for (const r of trackerRows) {
    const lat = Number(r.a?.latitude);
    const lon = Number(r.a?.longitude);
    const t = typeof r.lu === 'number' ? r.lu * 1000 : Date.parse(r.last_updated ?? '');
    if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(t)) fixes.push({ lat, lon, t });
  }
  fixes.sort((a, b) => a.t - b.t);
  return {
    sw: stamp(res[`switch.${p}_live_tracking`]),
    tr: stamp(trackerRows),
    fixes,
    battery: numeric(res[`sensor.${p}_battery`]),
    activity: numeric(res[`sensor.${p}_activity_time`]),
    hr: stamp(res[`sensor.${p}_resting_heart_rate_status`]),
  };
}

export function summarize(input: SessionInput): SessionSummary {
  const fixes = input.fixes.filter((f) => f.t >= input.start && f.t <= input.end).sort((a, b) => a.t - b.t);
  let distance = 0;
  let topKmh = 0;
  for (let i = 1; i < fixes.length; i++) {
    const gap = fixes[i].t - fixes[i - 1].t;
    if (gap > MAX_GAP_MS) continue;
    const d = distanceKm(fixes[i - 1], fixes[i]);
    distance += d;
    // Speeds over less than a minute are GPS jitter, so they're left out.
    if (gap >= MIN) topKmh = Math.max(topKmh, d / (gap / 3_600_000));
  }

  let farthestKm = 0;
  let farthestAt: number | undefined;
  if (input.home) {
    for (const f of fixes) {
      const d = distanceKm(input.home, f);
      if (d > farthestKm) {
        farthestKm = d;
        farthestAt = f.t;
      }
    }
  }

  // Stops: runs of fixes that stay within the stop radius of their first fix for at least STOP_MIN_MS.
  let stops = 0;
  let stopMs = 0;
  let i = 0;
  while (i < fixes.length) {
    let j = i;
    while (j + 1 < fixes.length && distanceKm(fixes[i], fixes[j + 1]) <= STOP_RADIUS_KM) j++;
    const dur = fixes[j].t - fixes[i].t;
    if (j > i && dur >= STOP_MIN_MS) {
      stops++;
      stopMs += dur;
      i = j + 1;
    } else {
      i++;
    }
  }

  const durationMin = (input.end - input.start) / MIN;
  const activeMin = accumulated(input.activity);
  const weight = Number.isFinite(input.weightKg) ? input.weightKg : 0;
  const kcal = (ACTIVE_MET - REST_MET) * weight * (activeMin / 60);
  const battery = input.battery;
  const batteryUsed = battery.length >= 2 ? battery[0].v - battery[battery.length - 1].v : undefined;

  return {
    start: input.start,
    end: input.end,
    roamingNow: input.roamingNow,
    durationMin,
    distanceKm: distance,
    farthestKm,
    farthestAt,
    avgKmh: durationMin > 0 ? distance / (durationMin / 60) : 0,
    topKmh,
    stops,
    stopMin: stopMs / MIN,
    activeMin,
    kcal,
    batteryUsed: batteryUsed !== undefined && batteryUsed >= 0 ? batteryUsed : undefined,
    heartElevated: input.heartRate.some((s) => s.state === 'elevated'),
    fixCount: fixes.length,
    route: fixes,
  };
}

/** Points for a polyline that fits the route into a width × height box, north up, with the longitude scaled by latitude. */
export function routePoints(route: Fix[], width: number, height: number, pad = 10): string {
  if (route.length < 2) return '';
  const lat0 = route.reduce((s, f) => s + f.lat, 0) / route.length;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = route.map((f) => f.lon * kx);
  const ys = route.map((f) => -f.lat);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(Math.max(...xs) - minX, 1e-9);
  const spanY = Math.max(Math.max(...ys) - minY, 1e-9);
  const scale = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY);
  const offX = (width - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;
  return route.map((_, k) => `${(offX + (xs[k] - minX) * scale).toFixed(1)},${(offY + (ys[k] - minY) * scale).toFixed(1)}`).join(' ');
}

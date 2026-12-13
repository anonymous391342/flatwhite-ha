import { el, button, connected, type Hass } from './types';
import type { ClimateConfig, ClimateRoom } from './climate-card';

export interface Point {
  t: number;
  v: number;
}

export const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
export const num = (s?: string) => (valid(s) ? Number(s) : NaN);

/**
 * True when Home Assistant is connected but none of the room's Meter Pro sensors reports: the meter is out of Bluetooth
 * range or its battery is flat. Only `unavailable` (or a missing entity) counts; `unknown` is a meter that hasn't sent
 * its first reading since Home Assistant started, which is not offline. Without Home Assistant nothing is offline.
 */
export function meterOffline(hass: Hass | undefined, room: ClimateRoom): boolean {
  if (!connected(hass)) return false;
  const ids = [room.temperature, room.humidity, room.co2].filter((id): id is string => !!id);
  return ids.length > 0 && ids.every((id) => {
    const s = hass!.states[id]?.state;
    return s === undefined || s === 'unavailable';
  });
}

/** The Offline tag beside a room's name, hidden until the room's meter drops out (`showOffline`). */
export function offlineTag(room: ClimateRoom): HTMLElement {
  const tag = el('span', 'meter-offline', 'Offline');
  tag.title = `The Meter Pro in ${room.name} isn't reporting. Check that it is in Bluetooth range and has battery.`;
  tag.hidden = true;
  return tag;
}

/** Shows or hides a room's Offline tag; only touches the node when that changes. */
export function showOffline(tag: HTMLElement, offline: boolean): void {
  if (tag.hidden === offline) tag.hidden = !offline;
}

/** Style for the Offline tag, added to every climate layout's own CSS. */
export const OFFLINE_CSS = `
.meter-offline {
  display: inline-block; margin-left: 8px; padding: 1px 7px; border-radius: 999px; vertical-align: 2px;
  font-size: 11px; font-weight: 600; letter-spacing: 0; line-height: 16px; white-space: nowrap;
  color: var(--danger); background: color-mix(in srgb, var(--danger) 14%, transparent);
}
.meter-offline[hidden] { display: none; }
`;

/** Saturation vapour pressure in hPa (Magnus formula). */
const vapour = (t: number) => 6.112 * Math.exp((17.62 * t) / (243.12 + t));
/** Absolute humidity in g/m³ from air temperature (°C) and relative humidity (%). */
export const absHumidity = (t: number, rh: number) => (216.7 * vapour(t) * rh) / 100 / (273.15 + t);
/** Absolute humidity in g/m³ from air temperature and dew point (both °C). */
export const absFromDewPoint = (t: number, td: number) => (216.7 * vapour(td)) / (273.15 + t);
/** Dew point in °C from air temperature (°C) and relative humidity (%). */
export function dewPoint(t: number, rh: number): number {
  const gamma = Math.log(rh / 100) + (17.62 * t) / (243.12 + t);
  return (243.12 * gamma) / (17.62 - gamma);
}

/** Checks the `climate:` block and returns a copy the cards can keep. */
export function validateClimateConfig(config: ClimateConfig): ClimateConfig {
  if (!Array.isArray(config.rooms) || !config.rooms.length) throw new Error('Add at least one room with its Meter Pro sensors.');
  for (const room of config.rooms) {
    if (!room.name) throw new Error('Every climate room needs a name.');
    if (!room.temperature && !room.humidity && !room.co2) throw new Error(`Give ${room.name} at least one sensor.`);
    for (const id of [room.temperature, room.humidity, room.co2]) {
      if (id && !id.startsWith('sensor.')) throw new Error(`Climate sensors must be sensor.… (got ${id}).`);
    }
  }
  if (config.outdoor && !config.outdoor.startsWith('weather.')) throw new Error('outdoor must be a weather entity (weather.…).');
  return { ...config, rooms: config.rooms.map((r) => ({ ...r })) };
}

/** Parses recorder history rows (minimal response) into time and value points. */
export function parseHistory(rows: any[] | undefined): Point[] {
  return (rows ?? [])
    .map((row: any) => ({
      t: typeof row.lu === 'number' ? row.lu * 1000 : Date.parse(row.last_changed ?? row.last_updated),
      v: Number(row.s ?? row.state),
    }))
    .filter((p: Point) => Number.isFinite(p.t) && Number.isFinite(p.v));
}

/** Keeps the recorder history of some entities, reloading at most once per `ttl` milliseconds. */
export class HistoryCache {
  private rows = new Map<string, Point[]>();
  private at = 0;
  private busy = false;
  private windowMs: number;
  private ttl: number;

  constructor(windowMs: number, ttl = 60_000) {
    this.windowMs = windowMs;
    this.ttl = ttl;
  }

  refresh(hass: Hass | undefined, ids: string[], onDone: () => void) {
    if (this.busy || !hass?.callWS || !ids.length || Date.now() - this.at < this.ttl) return;
    this.busy = true;
    this.at = Date.now();
    const start = new Date(Date.now() - this.windowMs).toISOString();
    hass
      .callWS({ type: 'history/history_during_period', start_time: start, entity_ids: ids, minimal_response: true, no_attributes: true })
      .then((result: any) => {
        for (const id of ids) this.rows.set(id, parseHistory(result?.[id]));
      })
      .catch(() => {})
      .finally(() => {
        this.busy = false;
        onDone();
      });
  }

  get(id?: string): Point[] {
    return id ? this.rows.get(id) ?? [] : [];
  }
}

/**
 * Hourly mean values from Home Assistant's long-term statistics for the last `days` days.
 * Keyed by entity, then by the hour (Math.round(ms / 3600000)).
 */
export async function hourlyMeans(hass: Hass, ids: string[], days: number): Promise<Map<string, Map<number, number>>> {
  if (!hass.callWS) return new Map();
  const start = new Date(Date.now() - days * 86_400_000).toISOString();
  const result: any = await hass.callWS({ type: 'recorder/statistics_during_period', start_time: start, statistic_ids: ids, period: 'hour', types: ['mean'] });
  const out = new Map<string, Map<number, number>>();
  for (const id of ids) {
    const byHour = new Map<number, number>();
    for (const row of result?.[id] ?? []) {
      const t = typeof row.start === 'number' ? row.start : Date.parse(row.start);
      const mean = Number(row.mean);
      if (Number.isFinite(t) && Number.isFinite(mean)) byHour.set(Math.round(t / 3_600_000), mean);
    }
    out.set(id, byHour);
  }
  return out;
}

/** The parts of a card every window-based layout shares: a title and a body. */
export interface Frame {
  card: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
}

/**
 * The Back and Next layout buttons. Each dispatches an event the home card listens for, so it can
 * step through the climate layouts. Used by every climate card's header.
 */
export function layoutButtons(host: HTMLElement): HTMLElement {
  const wrap = el('div', 'layout-nav');
  wrap.style.display = 'flex';
  wrap.style.gap = '4px';
  const fire = (name: string) => () => host.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true }));
  wrap.append(
    button('Previous layout', 'mdi:chevron-left', fire('flatwhite-climate-prev'), 'icon-button'),
    button('Next layout', 'mdi:chevron-right', fire('flatwhite-climate-next'), 'icon-button'),
  );
  return wrap;
}

/** Builds the card shell: header with the Back and Next layout buttons and a body. No footer. */
export function mountFrame(root: ShadowRoot, css: string, bodyClass: string): Frame {
  const style = el('style');
  style.textContent = css;
  root.append(style);
  const card = el('ha-card' as any, 'climate') as HTMLElement;
  root.append(card);

  const header = el('header');
  const heading = el('div', 'heading');
  const title = el('h2');
  heading.append(title, el('span', 'maker', 'Meter Pro'));
  header.append(heading, layoutButtons(root.host as HTMLElement));

  const body = el('div', bodyClass);
  card.append(header, body);
  return { card, title, body };
}

/** Sets the card's theme classes: light or dark, and glass or signature. The CSS does the rest. */
export function applyTheme(frame: Frame, hass: Hass | undefined, appearance: string | null, glassStyle: boolean): void {
  const dark = appearance ? appearance === 'dark' : hass?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;
  frame.card.className = `climate ${dark ? 'dark' : 'light'} ${glassStyle ? 'glass' : 'signature'}`;
}

import { el, setText, connected, type Hass } from './types';
import { layoutButtons, meterOffline, offlineTag, showOffline, OFFLINE_CSS } from './climate-data';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import climate from './climate.css' with { type: 'text' };

/** The layouts the Next button steps through, in order. */
export const CLIMATE_LAYOUTS = ['tiles', 'scale', 'rings', 'airing', 'advisor', 'night', 'heat'] as const;
export type ClimateLayout = (typeof CLIMATE_LAYOUTS)[number];

/** One room and its Meter Pro sensors. Any reading can be left out; it then shows as "—". */
export interface ClimateRoom {
  name: string;
  /** Temperature sensor, e.g. sensor.living_room_co2_meter_temperature */
  temperature?: string;
  /** Relative humidity sensor, e.g. sensor.living_room_co2_meter_humidity */
  humidity?: string;
  /** CO2 sensor in ppm, e.g. sensor.living_room_co2_meter_carbon_dioxide */
  co2?: string;
}

/** Set under `climate:` in the home card (or passed directly when used on its own). */
export interface ClimateConfig {
  rooms: ClimateRoom[];
  /** Heading shown on the card. Defaults to "Climate". */
  name?: string;
  style?: 'signature' | 'glass';
  /** 'tiles' (default) is the climate card; 'scale' draws CO2 and humidity as bars. */
  layout?: ClimateLayout;
  /** Outdoor weather entity, e.g. weather.terrace_oldenburg. Used by the Advisor layout. */
  outdoor?: string;
}

type Level = 'good' | 'warn' | 'high' | 'none';
type Metric = 'temperature' | 'humidity' | 'co2';

const METRIC_NAMES: Record<Metric, string> = { temperature: 'Temperature', humidity: 'Humidity', co2: 'CO2' };

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);

/** CO2 in ppm: under 800 fresh, up to 1400 stuffy (the CO2 alert automation fires above 1400), above that high. */
export function co2Level(ppm: number): Level {
  if (!Number.isFinite(ppm)) return 'none';
  return ppm < 800 ? 'good' : ppm <= 1400 ? 'warn' : 'high';
}

/** Relative humidity: 40–60 % is comfortable; drier is a warning, damper is high. */
export function humidityLevel(pct: number): Level {
  if (!Number.isFinite(pct)) return 'none';
  return pct < 40 ? 'warn' : pct > 60 ? 'high' : 'good';
}

function levelOf(metric: Metric, n: number): Level {
  if (metric === 'co2') return co2Level(n);
  if (metric === 'humidity') return humidityLevel(n);
  return 'none';
}

/**
 * Climate card: temperature, humidity and CO2 for each room, from Meter Pro sensors.
 *
 * Read-only. Values come straight from the sensor states in Home Assistant, so the card
 * never writes to anything. Each reading has a dot whose colour shows its level; there are no
 * state words and no footer.
 */
export class FlatwhiteClimateCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private rows: {
    room: ClimateRoom;
    tag: HTMLElement;
    cells: Partial<Record<Metric, { value: HTMLElement; unit: HTMLElement; dot: HTMLElement }>>;
  }[] = [];

  setConfig(config: ClimateConfig) {
    if (!Array.isArray(config.rooms) || !config.rooms.length) throw new Error('Add at least one room with its Meter Pro sensors.');
    for (const room of config.rooms) {
      if (!room.name) throw new Error('Every climate room needs a name.');
      if (!room.temperature && !room.humidity && !room.co2) throw new Error(`Give ${room.name} at least one sensor.`);
      for (const id of [room.temperature, room.humidity, room.co2]) {
        if (id && !id.startsWith('sensor.')) throw new Error(`Climate sensors must be sensor.… (got ${id}).`);
      }
    }
    this.config = { ...config, rooms: config.rooms.map((r) => ({ ...r })) };
    this.ensureDOM();
    this.buildRows();
    this.update();
  }

  set hass(value: Hass) {
    this.data = value;
    this.ensureDOM();
    this.update();
  }
  get hass() {
    return this.data as Hass;
  }

  connectedCallback() {
    this.ensureDOM();
    this.update();
  }
  disconnectedCallback() {}

  getCardSize() {
    return 6;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 4 };
  }

  /** Finds every Meter Pro room (sensor.<room>_co2_meter_temperature / _humidity / _carbon_dioxide). */
  static getStubConfig(hass: Hass): ClimateConfig {
    const rooms = new Map<string, ClimateRoom>();
    for (const id of Object.keys(hass.states)) {
      const match = id.match(/^sensor\.(.+)_co2_meter_(temperature|humidity|carbon_dioxide)$/);
      if (!match) continue;
      const [, slug, kind] = match;
      const room: ClimateRoom = rooms.get(slug) ?? { name: slug.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) };
      if (kind === 'temperature') room.temperature = id;
      else if (kind === 'humidity') room.humidity = id;
      else room.co2 = id;
      rooms.set(slug, room);
    }
    return { rooms: [...rooms.values()], style: 'signature' };
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + climate + OFFLINE_CSS;
    this.root.append(style);
    const card = el('ha-card' as any, 'climate') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    heading.append(this.nodes.title, el('span', 'maker', 'Meter Pro'));
    header.append(heading, layoutButtons(this));
    card.append(header);

    this.nodes.rooms = el('div', 'rooms');
    card.append(this.nodes.rooms);
  }

  /** Builds one block per room. Only the readings the room has a sensor for get a cell. */
  private buildRows() {
    this.nodes.rooms.replaceChildren();
    this.rows = this.config.rooms.map((room) => {
      const row = el('article', 'room');
      const name = el('div', 'room-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      row.append(name);
      const metrics = el('div', 'metrics');
      const cells: (typeof this.rows)[number]['cells'] = {};
      for (const metric of ['temperature', 'humidity', 'co2'] as Metric[]) {
        if (!room[metric]) continue;
        const cell = el('div', 'metric');
        const reading = el('div', 'reading');
        const value = el('span', 'metric-value', '—');
        const unit = el('span', 'metric-unit');
        reading.append(value, unit);
        const label = el('div', 'metric-label');
        const dot = el('span', 'dot');
        dot.setAttribute('aria-hidden', 'true');
        label.append(dot, METRIC_NAMES[metric]);
        cell.append(reading, label);
        metrics.append(cell);
        cells[metric] = { value, unit, dot };
      }
      row.append(metrics);
      this.nodes.rooms.append(row);
      return { room, tag, cells };
    });
  }

  private update() {
    if (!this.nodes.card || !this.rows.length) return;
    const h = this.data;
    const online = connected(h);
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : h?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;

    this.nodes.card.className = `climate ${dark ? 'dark' : 'light'} ${this.config.style === 'glass' ? 'glass' : 'signature'}`;
    setText(this.nodes.title, this.config.name || 'Climate');

    for (const { room, tag, cells } of this.rows) {
      showOffline(tag, meterOffline(h, room));
      for (const metric of Object.keys(cells) as Metric[]) {
        const cell = cells[metric]!;
        const sensor = room[metric] ? h?.states[room[metric]!] : undefined;
        const n = online ? num(sensor?.state) : NaN;
        const ok = Number.isFinite(n);

        if (metric === 'temperature') {
          setText(cell.value, ok ? n.toFixed(1) : '—');
          setText(cell.unit, ok ? String(sensor?.attributes.unit_of_measurement || '°C') : '');
        } else {
          setText(cell.value, ok ? String(Math.round(n)) : '—');
          setText(cell.unit, ok ? (metric === 'humidity' ? '%' : 'ppm') : '');
        }
        cell.dot.dataset.state = ok ? levelOf(metric, n) : 'none';
      }
    }
  }
}

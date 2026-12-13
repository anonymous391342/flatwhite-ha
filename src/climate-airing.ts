import { el, setText, setMarkup, connected, type Hass } from './types';
import { layoutButtons, meterOffline, offlineTag, showOffline, OFFLINE_CSS } from './climate-data';
import { FlatwhiteClimateCard, type ClimateConfig, type ClimateRoom } from './climate-card';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import airing from './climate-airing.css' with { type: 'text' };

/** The CO2 level the countdown runs to (the same level as the CO2 alert automation). */
const TARGET = 1400;
/** How much history the countdown learns from: the last six hours. */
const WINDOW_MIN = 360;
/** Bottom of the sparkline scale, in ppm. */
const FLOOR = 400;
const REFRESH_MS = 60_000;
const TICK_MS = 30_000;

interface Point {
  t: number;
  v: number;
}

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);

/**
 * Rise rates (ppm per minute) from the stretches in the history where CO2 climbed.
 * A stretch ends at a drop of more than 5 ppm. It counts only if it lasted at least 5 minutes
 * and rose at least 30 ppm, so short wobbles from people moving about are ignored.
 */
export function riseRates(points: Point[]): number[] {
  const rates: number[] = [];
  if (points.length < 2) return rates;
  let start = 0;
  const close = (end: number) => {
    const minutes = (points[end].t - points[start].t) / 60_000;
    const rise = points[end].v - points[start].v;
    if (minutes >= 5 && rise >= 30) rates.push(rise / minutes);
  };
  for (let i = 1; i < points.length; i++) {
    if (points[i].v < points[i - 1].v - 5) {
      close(i - 1);
      start = i;
    }
  }
  close(points.length - 1);
  return rates;
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Minutes until CO2 reaches the target at the given rise rate, or undefined when it is not rising. */
export function minutesToTarget(current: number, rate: number): number | undefined {
  if (current >= TARGET) return 0;
  return rate > 0 ? (TARGET - current) / rate : undefined;
}

/** "42 min", "1 h 5 min", "2 h". */
export function formatEta(minutes: number): string {
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The history as a small SVG: the CO2 line and a dashed line at the target. Numbers only, so safe to inject. */
export function sparkline(points: Point[]): string {
  if (points.length < 2) return '';
  const t0 = points[0].t;
  const span = points[points.length - 1].t - t0 || 1;
  let hi = TARGET + 100;
  for (const p of points) if (p.v > hi) hi = p.v;
  const y = (v: number) => (36 - ((v - FLOOR) / (hi - FLOOR)) * 34 - 1).toFixed(2);
  const line = points.map((p) => `${(((p.t - t0) / span) * 100).toFixed(2)},${y(p.v)}`).join(' ');
  const last = points[points.length - 1];
  return `<svg class="spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
    <line class="spark-target" x1="0" x2="100" y1="${y(TARGET)}" y2="${y(TARGET)}"/>
    <polyline class="spark-line" points="${line}"/>
    <circle class="spark-now" cx="100" cy="${y(last.v)}" r="2.2"/>
  </svg>`;
}

interface RoomNodes {
  room: ClimateRoom;
  block: HTMLElement;
  tag: HTMLElement;
  dot: HTMLElement;
  meta: HTMLElement;
  value: HTMLElement;
  caption: HTMLElement;
  spark: HTMLElement;
}

/**
 * Airing card: for each room, how long until CO2 reaches 1400 ppm. The estimate comes from the
 * room's own history over the last six hours: the median rate at which CO2 rose in past rises.
 * The countdown shortens as the value climbs. A sparkline shows the same six hours. The dot next
 * to each room shows how close the air is to the target: high = now, warn = within 30 min,
 * good = later, none = not rising.
 *
 * Read-only. Uses the same config as `climate:`.
 */
export class FlatwhiteClimateAiringCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private rooms: RoomNodes[] = [];
  private history = new Map<string, Point[]>();
  private fetchedAt = 0;
  private busy = false;
  private timer?: ReturnType<typeof setInterval>;

  setConfig(config: ClimateConfig) {
    if (!Array.isArray(config.rooms) || !config.rooms.length) throw new Error('Add at least one room with its Meter Pro sensors.');
    for (const room of config.rooms) {
      if (!room.name) throw new Error('Every climate room needs a name.');
      if (!room.temperature && !room.humidity && !room.co2) throw new Error(`Give ${room.name} at least one sensor.`);
      for (const id of [room.temperature, room.humidity, room.co2]) {
        if (id && !id.startsWith('sensor.')) throw new Error(`Climate sensors must be sensor entities (got ${id}).`);
      }
    }
    this.config = { ...config, rooms: config.rooms.map((r) => ({ ...r })) };
    this.ensureDOM();
    this.buildRooms();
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
    if (!this.timer) this.timer = setInterval(() => this.update(), TICK_MS);
  }
  disconnectedCallback() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  getCardSize() {
    return 6;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 4 };
  }

  static getStubConfig(hass: Hass): ClimateConfig {
    return FlatwhiteClimateCard.getStubConfig(hass);
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + airing + OFFLINE_CSS;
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

    this.nodes.list = el('div', 'airing-list');
    card.append(this.nodes.list);
  }

  private buildRooms() {
    this.nodes.list.replaceChildren();
    this.rooms = this.config.rooms.map((room) => {
      const block = el('article', 'airing-room');
      const top = el('div', 'airing-top');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      const name = el('span', 'airing-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      const meta = el('span', 'airing-meta', '');
      top.append(dot, name, meta);
      const value = el('div', 'airing-value', '—');
      const caption = el('div', 'airing-caption', '');
      const spark = el('div', 'airing-spark');
      block.append(top, value, caption, spark);
      this.nodes.list.append(block);
      return { room, block, tag, dot, meta, value, caption, spark };
    });
  }

  /** Loads the last six hours of CO2 for every room, at most once a minute. */
  private refreshHistory() {
    const hass = this.data;
    const ids = this.rooms.map((r) => r.room.co2).filter((id): id is string => !!id);
    if (this.busy || !hass?.callWS || !ids.length || Date.now() - this.fetchedAt < REFRESH_MS) return;
    this.busy = true;
    this.fetchedAt = Date.now();
    const start = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
    hass
      .callWS({ type: 'history/history_during_period', start_time: start, entity_ids: ids, minimal_response: true, no_attributes: true })
      .then((result: any) => {
        for (const id of ids) {
          this.history.set(
            id,
            (result?.[id] ?? [])
              .map((row: any) => ({
                t: typeof row.lu === 'number' ? row.lu * 1000 : Date.parse(row.last_changed ?? row.last_updated),
                v: Number(row.s ?? row.state),
              }))
              .filter((p: Point) => Number.isFinite(p.t) && Number.isFinite(p.v)),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        this.busy = false;
        this.update();
      });
  }

  private update() {
    if (!this.nodes.card || !this.rooms.length) return;
    this.refreshHistory();
    const h = this.data;
    const online = connected(h);
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : h?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;

    this.nodes.card.className = `climate ${dark ? 'dark' : 'light'} ${this.config.style === 'glass' ? 'glass' : 'signature'}`;
    setText(this.nodes.title, this.config.name || 'Airing');

    const read = (id?: string) => (id && online ? num(h?.states[id]?.state) : NaN);
    const now = Date.now();

    for (const { room, tag, dot, meta, value, caption, spark } of this.rooms) {
      showOffline(tag, meterOffline(h, room));
      if (!room.co2) {
        dot.dataset.state = 'none';
        setText(meta, '');
        setText(value, '—');
        setText(caption, 'No CO2 sensor in this room');
        setMarkup(spark, '');
        continue;
      }
      const n = read(room.co2);
      const ok = Number.isFinite(n);
      const recent = (this.history.get(room.co2) ?? []).filter((p) => p.t >= now - WINDOW_MIN * 60_000);
      const rates = riseRates(recent);
      const eta = ok ? minutesToTarget(n, median(rates)) : undefined;
      const temp = read(room.temperature);
      const hum = read(room.humidity);
      setText(meta, [
        ok ? `${Math.round(n)} ppm` : '',
        Number.isFinite(temp) ? `${temp.toFixed(1)} °C` : '',
        Number.isFinite(hum) ? `${Math.round(hum)} %` : '',
      ]
        .filter(Boolean)
        .join(' · '));
      setMarkup(spark, sparkline(recent));
      setText(caption, ok ? `to ${TARGET} ppm · ${rates.length} rise${rates.length === 1 ? '' : 's'} in 6 h` : '');

      if (!ok) {
        dot.dataset.state = 'none';
        setText(value, '—');
      } else if (n >= TARGET) {
        dot.dataset.state = 'high';
        setText(value, '0 min');
      } else if (eta === undefined) {
        dot.dataset.state = 'none';
        setText(value, '—');
      } else if (eta > WINDOW_MIN) {
        dot.dataset.state = 'good';
        setText(value, '> 6 h');
      } else {
        dot.dataset.state = eta <= 30 ? 'warn' : 'good';
        setText(value, formatEta(eta));
      }
    }
  }
}

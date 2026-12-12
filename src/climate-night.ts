import { el, setText, connected, type Hass } from './types';

/** Rebuilds a chart's markup only when it differs from what was drawn last: replacing the SVG with the same one on
 *  every update made Safari move the page and redrew for nothing. */
const drawn = new WeakMap<Element, string>();
function setMarkup(e: Element, markup: string) {
  if (drawn.get(e) === markup) return;
  drawn.set(e, markup);
  e.innerHTML = markup;
}
import { FlatwhiteClimateCard, co2Level, type ClimateConfig, type ClimateRoom } from './climate-card';
import { HistoryCache, validateClimateConfig, mountFrame, applyTheme, type Frame, type Point } from './climate-data';
import { sparkline } from './climate-airing';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import night from './climate-night.css' with { type: 'text' };

/** The CO2 level the night report counts time above (the same level as the CO2 alert). */
const TARGET = 1400;
const HISTORY_MS = 36 * 3_600_000;

/** Last night, 22:00 to 08:00. Before 08:00 that is the night still in progress, up to now. */
export function lastNight(now: number): { start: number; end: number } {
  const at = (offset: number, hour: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const morning = at(0, 8);
  return { start: at(-1, 22), end: now >= morning ? morning : now };
}

export interface NightStats {
  mean: number;
  peak: number;
  peakAt: number;
  minutesOver: number;
  series: Point[];
}

/** Mean, peak and minutes above the target within the range. Undefined when there are too few readings. */
export function nightStats(points: Point[], range: { start: number; end: number }): NightStats | undefined {
  const inside = points.filter((p) => p.t >= range.start && p.t <= range.end);
  if (inside.length < 3) return undefined;
  let sum = 0;
  let peak = -Infinity;
  let peakAt = 0;
  let minutesOver = 0;
  inside.forEach((p, i) => {
    sum += p.v;
    if (p.v > peak) {
      peak = p.v;
      peakAt = p.t;
    }
    // A reading holds until the next one. Gaps count at most 30 minutes, so a dropped connection is not counted as time above.
    if (i > 0 && inside[i - 1].v >= TARGET) minutesOver += Math.min(30, (p.t - inside[i - 1].t) / 60_000);
  });
  return { mean: sum / inside.length, peak, peakAt, minutesOver, series: inside };
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

interface RoomNodes {
  room: ClimateRoom;
  dot: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
  caption: HTMLElement;
  verdict: HTMLElement;
  spark: HTMLElement;
}

/**
 * Night report. For each room with a CO2 sensor: last night's peak, average and minutes above
 * 1400 ppm, with the night's curve. The night runs from 22:00 to 08:00. The dot shows the night's
 * peak level; there are no state words and no footer.
 *
 * Read-only. Uses the same config as `climate:`.
 */
export class FlatwhiteClimateNightCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private frame?: Frame;
  private rows: RoomNodes[] = [];
  private night?: HTMLElement;
  private history = new HistoryCache(HISTORY_MS);
  private timer?: ReturnType<typeof setInterval>;

  setConfig(config: ClimateConfig) {
    this.config = validateClimateConfig(config);
    this.mount();
    this.build();
    this.update();
  }

  set hass(value: Hass) {
    this.data = value;
    this.mount();
    this.update();
  }
  get hass() {
    return this.data as Hass;
  }

  connectedCallback() {
    this.mount();
    this.update();
    if (!this.timer) this.timer = setInterval(() => this.update(), 30_000);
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

  private mount() {
    if (this.frame) return;
    this.frame = mountFrame(this.root, css + glass + night, 'night-list');
  }

  private build() {
    const body = this.frame!.body;
    body.replaceChildren();
    this.night = el('div', 'night-date', '');
    body.append(this.night);
    this.rows = this.config.rooms.map((room) => {
      const block = el('article', 'night-room');
      const top = el('div', 'night-top');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      const reading = el('span', 'night-reading');
      const value = el('span', 'night-value', '—');
      const unit = el('span', 'night-unit');
      reading.append(value, unit);
      top.append(dot, el('span', 'night-name', room.name), reading);
      const verdict = el('div', 'night-verdict', '');
      const caption = el('div', 'night-caption', '');
      const spark = el('div', 'night-spark');
      block.append(top, verdict, caption, spark);
      body.append(block);
      return { room, dot, value, unit, caption, verdict, spark };
    });
  }

  private update() {
    if (!this.frame) return;
    const h = this.data;
    const online = connected(h);
    applyTheme(this.frame, h, this.getAttribute('appearance'), this.config.style === 'glass');
    setText(this.frame.title, this.config.name || 'Night report');

    this.history.refresh(
      h,
      this.rows.map((r) => r.room.co2).filter((id): id is string => !!id),
      () => this.update(),
    );

    const range = lastNight(Date.now());
    const locale = h?.locale?.language || navigator.language;
    setText(this.night!, `Night of ${new Date(range.start).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'short' })}`);

    for (const { room, dot, value, unit, caption, verdict, spark } of this.rows) {
      if (!room.co2) {
        dot.dataset.state = 'none';
        setText(value, '—');
        setText(unit, '');
        setText(verdict, 'No CO2 sensor in this room');
        setText(caption, '');
        setMarkup(spark, '');
        continue;
      }
      const stats = online ? nightStats(this.history.get(room.co2), range) : undefined;
      if (!stats) {
        dot.dataset.state = 'none';
        setText(value, '—');
        setText(unit, '');
        setText(verdict, 'No data for last night');
        setText(caption, '');
        setMarkup(spark, '');
        continue;
      }
      dot.dataset.state = co2Level(stats.peak);
      setText(value, String(Math.round(stats.peak)));
      setText(unit, 'ppm peak');
      setText(verdict, `${Math.round(stats.minutesOver)} min over ${TARGET} ppm`);
      setText(caption, `Peak at ${clock(stats.peakAt)} · average ${Math.round(stats.mean)} ppm`);
      setMarkup(spark, sparkline(stats.series));
    }
  }
}

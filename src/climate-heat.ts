import { el, setText, connected, type Hass } from './types';
import { FlatwhiteClimateCard, co2Level, type ClimateConfig, type ClimateRoom } from './climate-card';
import { hourlyMeans, validateClimateConfig, mountFrame, applyTheme, meterOffline, offlineTag, showOffline, OFFLINE_CSS, type Frame } from './climate-data';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import heat from './climate-heat.css' with { type: 'text' };

const DAYS = 7;
const REFRESH_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;

interface RoomNodes {
  room: ClimateRoom;
  block: HTMLElement;
  tag: HTMLElement;
  peak: HTMLElement;
  grid: HTMLElement;
}

/**
 * Weekly heatmap. Each room is a grid: a row per day for the last week, a cell per hour, coloured
 * by the average CO2 for that hour. The cell colours are the data, so there is no dot and no footer.
 *
 * Uses Home Assistant's long-term statistics, so it fills in as the recorder has data. Read-only.
 * Uses the same config as `climate:`.
 */
export class FlatwhiteClimateHeatCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private frame?: Frame;
  private rows: RoomNodes[] = [];
  private hourly = new Map<string, Map<number, number>>();
  private fetchedAt = 0;
  private busy = false;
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
    if (!this.timer) this.timer = setInterval(() => this.update(), 60_000);
  }
  disconnectedCallback() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  getCardSize() {
    return 7;
  }
  getGridOptions() {
    return { columns: 12, rows: 7, min_columns: 6, min_rows: 5 };
  }

  static getStubConfig(hass: Hass): ClimateConfig {
    return FlatwhiteClimateCard.getStubConfig(hass);
  }

  private mount() {
    if (this.frame) return;
    this.frame = mountFrame(this.root, css + glass + heat + OFFLINE_CSS, 'heat-list');
  }

  private build() {
    const body = this.frame!.body;
    body.replaceChildren();
    this.rows = this.config.rooms.map((room) => {
      const block = el('article', 'heat-room');
      const top = el('div', 'heat-top');
      const name = el('span', 'heat-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      top.append(name);
      const peak = el('span', 'heat-peak', '');
      top.append(peak);
      const grid = el('div', 'heat-grid');
      block.append(top, grid);
      body.append(block);
      return { room, block, tag, peak, grid };
    });
  }

  /** Loads the hourly means at most every 15 minutes; the statistics only change once an hour. */
  private refresh() {
    const hass = this.data;
    const ids = this.rows.map((r) => r.room.co2).filter((id): id is string => !!id);
    if (this.busy || !hass?.callWS || !ids.length || Date.now() - this.fetchedAt < REFRESH_MS) return;
    this.busy = true;
    this.fetchedAt = Date.now();
    hourlyMeans(hass, ids, DAYS)
      .then((map) => {
        this.hourly = map;
      })
      .catch(() => {})
      .finally(() => {
        this.busy = false;
        this.update();
      });
  }

  private update() {
    if (!this.frame) return;
    const h = this.data;
    const online = connected(h);
    applyTheme(this.frame, h, this.getAttribute('appearance'), this.config.style === 'glass');
    setText(this.frame.title, this.config.name || 'Week heatmap');
    this.refresh();

    const now = Date.now();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const locale = h?.locale?.language || navigator.language;
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });

    for (const { room, block, tag, peak, grid } of this.rows) {
      if (!room.co2) {
        block.hidden = true;
        continue;
      }
      block.hidden = false;
      // The week comes from statistics and still shows; the tag says the meter isn't reporting now.
      showOffline(tag, meterOffline(h, room));
      const byHour = this.hourly.get(room.co2) ?? new Map<number, number>();

      const cells: HTMLElement[] = [el('span', 'heat-head', '')];
      for (let hour = 0; hour < 24; hour++) cells.push(el('span', 'heat-hour', hour % 6 === 0 ? String(hour) : ''));

      const sums = new Array<number>(24).fill(0);
      const counts = new Array<number>(24).fill(0);
      for (let d = 0; d < DAYS; d++) {
        const day = new Date(today);
        day.setDate(today.getDate() - (DAYS - 1 - d));
        cells.push(el('span', 'heat-day', weekday.format(day)));
        for (let hour = 0; hour < 24; hour++) {
          const start = day.getTime() + hour * HOUR_MS;
          const v = byHour.get(Math.round(start / HOUR_MS));
          const future = start > now;
          const cell = el('i', 'heat-cell');
          if (!online || future || v === undefined) {
            cell.dataset.state = 'none';
            cell.title = `${String(hour).padStart(2, '0')}:00 · no data`;
          } else {
            cell.dataset.state = co2Level(v);
            cell.title = `${String(hour).padStart(2, '0')}:00 · ${Math.round(v)} ppm`;
            sums[hour] += v;
            counts[hour] += 1;
          }
          cells.push(cell);
        }
      }
      grid.replaceChildren(...cells);

      // The hour of day with the highest average CO2 across the week.
      let bestHour = -1;
      let bestMean = -Infinity;
      for (let hour = 0; hour < 24; hour++) {
        if (!counts[hour]) continue;
        const mean = sums[hour] / counts[hour];
        if (mean > bestMean) {
          bestMean = mean;
          bestHour = hour;
        }
      }
      setText(peak, bestHour >= 0 ? `Peak ${String(bestHour).padStart(2, '0')}:00` : 'No statistics yet');
    }
  }
}

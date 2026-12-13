import { el, setText, connected, type Hass } from './types';
import { layoutButtons, meterOffline, offlineTag, showOffline, OFFLINE_CSS } from './climate-data';
import { FlatwhiteClimateCard, co2Level, humidityLevel, type ClimateConfig, type ClimateRoom } from './climate-card';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import scale from './climate-scale.css' with { type: 'text' };

type Level = 'good' | 'warn' | 'high' | 'none';
type Metric = 'co2' | 'humidity';

/** The CO2 bar runs from 400 to 2000 ppm; the humidity bar from 0 to 100 %. */
const CO2_RANGE: [number, number] = [400, 2000];

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);
/** Position of a value along its bar, 0 to 100 percent. */
const place = (value: number, [min, max]: [number, number]) => Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

interface Bar {
  row: HTMLElement;
  dot: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
  marker: HTMLElement;
}
interface RoomNodes {
  room: ClimateRoom;
  tag: HTMLElement;
  temp?: { value: HTMLElement; unit: HTMLElement };
  co2?: Bar;
  humidity?: Bar;
}

/**
 * Climate card, scale layout. Each room is a block: its temperature in large type, then CO2 and
 * humidity drawn as bars with a marker at the current value. Each bar has a dot whose colour
 * shows its level; there are no state words and no footer.
 *
 * Read-only, like the climate card. Uses the same config as `climate:`.
 */
export class FlatwhiteClimateScaleCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private rooms: RoomNodes[] = [];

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
  }
  disconnectedCallback() {}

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
    style.textContent = css + glass + scale + OFFLINE_CSS;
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

    this.nodes.list = el('div', 'scale-list');
    card.append(this.nodes.list);
  }

  private bar(metric: Metric, label: string): Bar {
    const row = el('div', 'scale-row');
    row.dataset.metric = metric;
    const head = el('div', 'scale-head');
    const name = el('span', 'scale-metric');
    const dot = el('span', 'dot');
    dot.setAttribute('aria-hidden', 'true');
    name.append(dot, label);
    const reading = el('span', 'scale-reading');
    const value = el('span', 'scale-value', '—');
    const unit = el('span', 'scale-unit');
    reading.append(value, unit);
    head.append(name, reading);
    const track = el('div', 'scale-track');
    track.dataset.metric = metric;
    const marker = el('span', 'scale-marker');
    track.append(marker);
    row.append(head, track);
    return { row, dot, value, unit, marker };
  }

  /** One block per room. Only the readings the room has a sensor for get drawn. */
  private buildRooms() {
    this.nodes.list.replaceChildren();
    this.rooms = this.config.rooms.map((room) => {
      const block = el('article', 'scale-room');
      const top = el('div', 'scale-top');
      const name = el('span', 'scale-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      top.append(name);
      const nodes: RoomNodes = { room, tag };
      if (room.temperature) {
        const temp = el('span', 'scale-temp');
        const value = el('span', 'scale-value', '—');
        const unit = el('span', 'scale-unit');
        temp.append(value, unit);
        top.append(temp);
        nodes.temp = { value, unit };
      }
      block.append(top);
      if (room.co2) {
        nodes.co2 = this.bar('co2', 'CO2');
        block.append(nodes.co2.row);
      }
      if (room.humidity) {
        nodes.humidity = this.bar('humidity', 'Humidity');
        block.append(nodes.humidity.row);
      }
      this.nodes.list.append(block);
      return nodes;
    });
  }

  private paint(bar: Bar, metric: Metric, n: number, level: Level) {
    const ok = Number.isFinite(n);
    setText(bar.value, ok ? String(Math.round(n)) : '—');
    setText(bar.unit, ok ? (metric === 'co2' ? 'ppm' : '%') : '');
    bar.dot.dataset.state = level;
    bar.marker.hidden = !ok;
    if (ok) bar.marker.style.left = `${metric === 'co2' ? place(n, CO2_RANGE) : place(n, [0, 100])}%`;
  }

  private update() {
    if (!this.nodes.card || !this.rooms.length) return;
    const h = this.data;
    const online = connected(h);
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : h?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;

    this.nodes.card.className = `climate ${dark ? 'dark' : 'light'} ${this.config.style === 'glass' ? 'glass' : 'signature'}`;
    setText(this.nodes.title, this.config.name || 'Climate');

    const read = (id?: string) => (id && online ? num(h?.states[id]?.state) : NaN);
    for (const { room, tag, temp, co2, humidity } of this.rooms) {
      showOffline(tag, meterOffline(h, room));
      if (temp) {
        const t = read(room.temperature);
        const ok = Number.isFinite(t);
        setText(temp.value, ok ? t.toFixed(1) : '—');
        setText(temp.unit, ok ? String(h?.states[room.temperature!]?.attributes.unit_of_measurement || '°C') : '');
      }
      if (co2) {
        const n = read(room.co2);
        this.paint(co2, 'co2', n, co2Level(n));
      }
      if (humidity) {
        const n = read(room.humidity);
        this.paint(humidity, 'humidity', n, humidityLevel(n));
      }
    }
  }
}

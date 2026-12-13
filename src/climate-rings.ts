import { el, setText, connected, type Hass } from './types';
import { layoutButtons, meterOffline, offlineTag, showOffline, OFFLINE_CSS } from './climate-data';
import { FlatwhiteClimateCard, co2Level, humidityLevel, type ClimateConfig, type ClimateRoom } from './climate-card';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import rings from './climate-rings.css' with { type: 'text' };

type Level = 'good' | 'warn' | 'high' | 'none';
type Metric = 'co2' | 'humidity';

const COLOUR: Record<Level, string> = { good: 'var(--success)', warn: 'var(--warning)', high: 'var(--danger)', none: 'var(--muted)' };
const CO2_RANGE: [number, number] = [400, 2000];

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);
/** How far round a ring a value has filled, 0 to 100 percent. */
const fill = (value: number, [min, max]: [number, number]) => Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

interface Ring {
  block: HTMLElement;
  dot: HTMLElement;
  ring: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
}
interface RoomNodes {
  room: ClimateRoom;
  tag: HTMLElement;
  temp?: { value: HTMLElement; unit: HTMLElement };
  co2?: Ring;
  humidity?: Ring;
}

/**
 * Climate card, rings layout. Each room shows its temperature in large type, then CO2 and
 * humidity as rings that fill as the value rises. The ring is coloured by level, and a dot
 * under it repeats that colour; there are no state words and no footer.
 *
 * Read-only. Uses the same config as `climate:`.
 */
export class FlatwhiteClimateRingsCard extends HTMLElement {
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
    style.textContent = css + glass + rings + OFFLINE_CSS;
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

    this.nodes.list = el('div', 'rings-list');
    card.append(this.nodes.list);
  }

  private ring(base: string): Ring {
    const block = el('div', 'ring-block');
    const wrap = el('div', 'ring-wrap');
    const ring = el('div', 'ring');
    const centre = el('div', 'ring-centre');
    const value = el('span', 'ring-value', '—');
    const unit = el('span', 'ring-unit');
    centre.append(value, unit);
    wrap.append(ring, centre);
    const dot = el('span', 'dot');
    dot.setAttribute('aria-hidden', 'true');
    const caption = el('span', 'ring-caption');
    caption.append(dot, base);
    block.append(wrap, caption);
    return { block, dot, ring, value, unit };
  }

  /** One block per room. Only the readings the room has a sensor for get a ring. */
  private buildRooms() {
    this.nodes.list.replaceChildren();
    this.rooms = this.config.rooms.map((room) => {
      const block = el('article', 'rings-room');
      const top = el('div', 'rings-top');
      const name = el('span', 'rings-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      top.append(name);
      const nodes: RoomNodes = { room, tag };
      if (room.temperature) {
        const temp = el('span', 'rings-temp');
        const value = el('span', 'rings-temp-value', '—');
        const unit = el('span', 'rings-temp-unit');
        temp.append(value, unit);
        top.append(temp);
        nodes.temp = { value, unit };
      }
      block.append(top);
      const pair = el('div', 'rings-pair');
      if (room.co2) {
        nodes.co2 = this.ring('CO2');
        pair.append(nodes.co2.block);
      }
      if (room.humidity) {
        nodes.humidity = this.ring('Humidity');
        pair.append(nodes.humidity.block);
      }
      block.append(pair);
      this.nodes.list.append(block);
      return nodes;
    });
  }

  private paint(r: Ring, metric: Metric, n: number, level: Level) {
    const ok = Number.isFinite(n);
    setText(r.value, ok ? String(Math.round(n)) : '—');
    setText(r.unit, ok ? (metric === 'co2' ? 'ppm' : '%') : '');
    r.ring.style.setProperty('--c', COLOUR[level]);
    r.ring.style.setProperty('--p', String(ok ? (metric === 'co2' ? fill(n, CO2_RANGE) : fill(n, [0, 100])) : 0));
    r.dot.dataset.state = level;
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

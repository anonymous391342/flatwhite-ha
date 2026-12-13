import { photo as photoUrl, bindFirstPhoto } from './photos';
import { el, button, icon, connected, loadPrefs, savePrefs, setAttr, setChildren, setStyleProp, setText, fillRanges, syncRange, type Hass } from './types';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import purifier from './purifier.css' with { type: 'text' };

/** Set under `purifier:` in the home card (or passed directly when used on its own). */
export interface PurifierConfig {
  /** The purifier's fan entity, e.g. fan.living_room_air_purifier. Every other entity is derived from it. */
  fan?: string;
  /** Air quality sensors. Each defaults to the fan's own, e.g. fan.blue_signature → sensor.blue_signature_pm2_5. */
  pm25?: string;
  pm1?: string;
  pm10?: string;
  voc?: string;
  temperature?: string;
  humidity?: string;
  /** Filter life in %, and the binary sensor that goes on when it is spent. */
  filter?: string;
  filter_due?: string;
  /** Child lock switch, and the connectivity binary sensor. */
  lock?: string;
  online?: string;
  /** How long a new filter lasts, for the "about n months left" line. The Blue Signature's is a year. */
  filter_months?: number;
  /** Photo file name in the photos folder. Tried before blue-air-signature-large.webp and air-purifier.webp. */
  photo?: string;
  /** Heading shown on the card. Defaults to "Air purifier". */
  name?: string;
  /** Maker shown under the heading. Defaults to "Blueair". */
  maker?: string;
  style?: 'signature' | 'glass';
  /** Room id this card belongs to, e.g. living_room. The card shows on that room's page. */
  room?: string;
  /** Room name shown next to "Blueair". Filled in by the home card from `room`. */
  location?: string;
  /** Sample readings instead of the device's own. On by default until the fan entity exists in Home Assistant. */
  demo?: boolean;
  /**
   * Every purifier, for the room switch in the title bar. The home card fills this in on the overview; the card shows
   * one purifier at a time, picked on the switch. With one purifier (or none) there is no switch.
   */
  rooms?: PurifierConfig[];
}

/** The purifier last picked on the room switch (its fan entity), kept in the browser. */
const ROOM_KEY = 'flatwhite-purifier-room';

/** The Blue Signature's own preset modes, as the Blueair integration names them (manual_fan, auto, night, eco). */
const MODE_LABELS: Record<string, string> = { auto: 'Automatic', night: 'Night', eco: 'Eco', manual_fan: 'Manual', manual: 'Manual', fan_speed: 'Manual' };
/** The modes the card offers, in this order. Eco and any other preset the device has are left out. */
const MODES = ['night', 'manual_fan', 'auto'];
/** Preset values that mean "the fan is on the speed I chose", so the speed row drives the unit. */
const MANUAL = new Set(['manual_fan', 'manual', 'fan_speed', '']);
/** Five manual speeds, named from slowest to fastest. */
const SPEEDS = 5;
const SPEED_LABELS = ['Sleep', 'Low', 'Medium', 'High', 'Turbo'];
/** A speed's name when the device has five speeds; its number otherwise, since the names would not line up. */
const speedLabel = (step: number, speeds: number) => (speeds === SPEED_LABELS.length ? SPEED_LABELS[step - 1] : String(step));
const FILTER_MONTHS = 12;
/** Filter life at or below this is "replace the filter", when there is no filter-expiration sensor to say so. */
const FILTER_LOW = 10;
/** Minimum gap between two commands, so rapid taps cannot send a stream of them. */
const SWITCH_DELAY_MS = 500;

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);

/**
 * PM2.5 bands, in µg/m³, as air purifiers and the WHO guidance read them: good up to 12,
 * then fair, poor and very poor. `to` is the top of each band; the last one is where the bar ends.
 */
export const BANDS: { to: number; label: string; tone: string }[] = [
  { to: 12, label: 'Good', tone: 'good' },
  { to: 35, label: 'Fair', tone: 'fair' },
  { to: 55, label: 'Poor', tone: 'poor' },
  { to: 110, label: 'Very poor', tone: 'bad' },
];

/** The band a PM2.5 reading falls in, or undefined when there is no reading. */
export function band(value: number) {
  if (!Number.isFinite(value) || value < 0) return undefined;
  return BANDS.find((b) => value <= b.to) ?? BANDS[BANDS.length - 1];
}

/**
 * Where the needle sits on the band bar, as a percentage of its width: each band takes an equal
 * share, and the reading's place inside its own band decides where in that share it lands.
 */
export function needle(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  const share = 100 / BANDS.length;
  for (let i = 0; i < BANDS.length; i++) {
    const low = i ? BANDS[i - 1].to : 0;
    const high = BANDS[i].to;
    if (value <= high || i === BANDS.length - 1) return Math.min(100, (i + Math.min(1, (value - low) / (high - low))) * share);
  }
  return 100;
}

/** Roughly how many months of filter are left, from the life remaining in % (a new filter lasts a year). */
export function filterMonths(percent: number, months = FILTER_MONTHS): number | undefined {
  if (!Number.isFinite(percent) || percent <= 0) return undefined;
  const left = (Math.min(100, percent) / 100) * months;
  return left >= 0.5 ? Math.round(left) : undefined;
}

/** Sample readings, shown until the purifier itself is in Home Assistant. A calm, plausible snapshot. */
const SAMPLE = {
  sample: true,
  online: true,
  on: true,
  mode: 'auto',
  modes: [...MODES],
  speed: 2,
  speeds: SPEEDS,
  pm25: 7,
  pm1: 4,
  pm10: 11,
  voc: 112,
  temperature: 21.4,
  humidity: 44,
  filter: 78,
  due: false,
  lock: false,
};
type Snapshot = typeof SAMPLE;

/**
 * Air purifier card for a Blueair Blue Signature (Large or Medium), controlled through Home Assistant's
 * Blueair integration: one fan entity with Auto, Night, Eco and four manual speeds, plus its own
 * PM1 / PM2.5 / PM10 and tVOC sensors, filter life and child lock.
 *
 * The card leads with PM2.5, because that is the number the purifier is working on: the reading, the band
 * it falls in (good → very poor) and the other pollutants beside it. Below that are the mode and the fan
 * speed; Auto, Night and Eco set the speed themselves, so the speed row shows nothing selected there and
 * tapping a speed moves the unit to Manual (which is what the integration does).
 *
 * Until the fan entity exists, the card shows sample readings and says so, so it can be laid out and
 * styled before the device arrives. It switches to the real thing by itself once the entity turns up.
 */
export class FlatwhitePurifierCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: PurifierConfig = {};
  /** The purifiers on the switch (two or more), each a full config; empty without a switch. */
  private rooms: PurifierConfig[] = [];
  /** What the card was given, so a purifier picked on the switch keeps the card's style, name and maker. */
  private base: PurifierConfig = {};
  /** Whether the purifier was picked with Home Assistant's states at hand (to start on a running one). */
  private pickedLive = false;
  private roomButtons: HTMLButtonElement[] = [];
  private data?: Hass;
  private pending = false;
  private error = '';
  private nodes: Record<string, HTMLElement> = {};
  private modeButtons: HTMLButtonElement[] = [];
  private lockButton?: HTMLButtonElement;
  private speedButtons: HTMLButtonElement[] = [];
  private preferences: Record<string, string> = {};
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  private offsetInput?: HTMLInputElement;
  private lastSwitch = 0;
  /** The sample, while it is showing: the buttons change this instead of the device, so the card can be tried out. */
  private demoState: Snapshot = { ...SAMPLE };

  setConfig(config: PurifierConfig) {
    const rooms = (config.rooms ?? []).filter((r) => r.fan);
    this.rooms = rooms.length > 1 ? rooms : [];
    // With a switch only the card-wide settings carry over, so a purifier never borrows another's sensors or photo.
    this.base = this.rooms.length ? { style: config.style, name: config.name, maker: config.maker } : { ...config, rooms: undefined };
    this.pickedLive = !!this.data;
    this.useRoom(this.rooms.length ? this.pick() : config);
  }

  /** The purifier to show: the one picked last on this browser if it is still on the switch, else the first running one, else the first. */
  private pick(): PurifierConfig {
    const saved = loadPrefs(ROOM_KEY).fan;
    return this.rooms.find((r) => r.fan === saved) ?? this.rooms.find((r) => this.entity(r.fan)?.state === 'on') ?? this.rooms[0];
  }

  /** Shows one purifier: its settings over the card-wide ones. */
  private useRoom(room: PurifierConfig) {
    const config: PurifierConfig = {
      ...this.base,
      ...room,
      style: room.style ?? this.base.style,
      name: room.name ?? this.base.name,
      maker: room.maker ?? this.base.maker,
      rooms: undefined,
    };
    if (config.fan && !config.fan.startsWith('fan.')) throw new Error('purifier.fan must be a fan entity (fan.…).');
    if (config.fan !== this.config.fan) {
      this.demoState = { ...SAMPLE };
      this.error = '';
    }
    this.config = config;
    this.preferences = loadPrefs(this.key);
    this.ensureDOM();
    this.update();
  }

  /** Switches to the purifier with this fan entity, if it is on the switch (also used by the overview's capsules). */
  selectFan(fan: string) {
    const room = this.rooms.find((r) => r.fan === fan);
    if (!room || this.pending || fan === this.config.fan) return;
    savePrefs(ROOM_KEY, { fan });
    this.useRoom(room);
  }

  set hass(value: Hass) {
    this.data = value;
    // Picked before Home Assistant's states were here: pick again now, once, so the card can start on a running purifier.
    if (this.rooms.length && !this.pickedLive) {
      this.pickedLive = true;
      const room = this.pick();
      if (room.fan !== this.config.fan) this.useRoom(room);
    }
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
  getCardSize() {
    return 7;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 };
  }

  static getStubConfig(hass: Hass) {
    const fan = Object.keys(hass.states).find((id) => id.startsWith('fan.') && /purifier|blueair|signature/.test(id));
    return { fan: fan || 'fan.blue_signature', style: 'signature' };
  }

  private get key() {
    return 'flatwhite-purifier:' + (this.config.fan || this.config.room || 'sample');
  }
  private entity(id?: string) {
    return id ? this.data?.states[id] : undefined;
  }
  private get cardStyle() {
    return this.config.style || 'signature';
  }
  /** fan.blue_signature → blue_signature, the object id every other entity of the device hangs off. */
  private get slug() {
    return (this.config.fan || '').replace(/^fan\./, '');
  }
  private derived(domain: string, suffix: string) {
    return this.slug ? `${domain}.${this.slug}_${suffix}` : '';
  }
  private get ids() {
    const c = this.config;
    return {
      pm25: c.pm25 ?? this.derived('sensor', 'pm2_5'),
      pm1: c.pm1 ?? this.derived('sensor', 'pm1'),
      pm10: c.pm10 ?? this.derived('sensor', 'pm10'),
      voc: c.voc ?? this.derived('sensor', 'voc'),
      temperature: c.temperature ?? this.derived('sensor', 'temperature'),
      humidity: c.humidity ?? this.derived('sensor', 'humidity'),
      filter: c.filter ?? this.derived('sensor', 'filter_life'),
      due: c.filter_due ?? this.derived('binary_sensor', 'filter_expiration'),
      lock: c.lock ?? this.derived('switch', 'child_lock'),
      online: c.online ?? this.derived('binary_sensor', 'online'),
    };
  }
  /** Sample readings while the device isn't in Home Assistant yet (or when `demo: true` says so). */
  private get demo() {
    if (this.config.demo !== undefined) return this.config.demo;
    return !this.config.fan || !this.entity(this.config.fan);
  }
  private get imageScale() {
    const v = Number(this.preferences.size);
    return Number.isFinite(v) && v > 0 ? Math.min(180, Math.max(50, v)) / 100 : 1;
  }
  /** Vertical nudge of the photo in px; negative moves it up. */
  private get offsetY() {
    const v = Number(this.preferences.offsetY);
    return Number.isFinite(v) ? Math.min(100, Math.max(-100, v)) : 0;
  }

  /** Everything the card shows, from Home Assistant or from the sample. */
  private snapshot(): Snapshot {
    if (this.demo) return this.demoState;
    const ids = this.ids;
    const fan = this.entity(this.config.fan);
    const onlineSensor = this.entity(ids.online)?.state;
    const online = connected(this.data) && valid(fan?.state) && onlineSensor !== 'off';
    const step = Number(fan?.attributes.percentage_step);
    const speeds = Number.isFinite(step) && step > 0 ? Math.max(1, Math.round(100 / step)) : SPEEDS;
    const percentage = fan?.attributes.percentage;
    const presets = fan?.attributes.preset_modes;
    const filter = num(this.entity(ids.filter)?.state);
    return {
      sample: false,
      online,
      on: fan?.state === 'on',
      mode: String(fan?.attributes.preset_mode ?? ''),
      modes: Array.isArray(presets) && presets.length ? presets.map(String) : MODES,
      speed: typeof percentage === 'number' && percentage > 0 ? Math.max(1, Math.round((percentage / 100) * speeds)) : NaN,
      speeds,
      pm25: num(this.entity(ids.pm25)?.state),
      pm1: num(this.entity(ids.pm1)?.state),
      pm10: num(this.entity(ids.pm10)?.state),
      voc: num(this.entity(ids.voc)?.state),
      temperature: num(this.entity(ids.temperature)?.state),
      humidity: num(this.entity(ids.humidity)?.state),
      filter,
      due: this.entity(ids.due)?.state === 'on' || (Number.isFinite(filter) && filter <= FILTER_LOW),
      lock: this.entity(ids.lock)?.state === 'on',
    };
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + purifier;
    this.root.append(style);
    const card = el('ha-card' as any, 'purifier') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    // Header: name, maker, appearance and power
    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    this.nodes.maker = el('span', 'maker', 'Blueair');
    heading.append(this.nodes.title, this.nodes.maker);
    header.append(heading);
    // The room switch: the appearance button (shown on hover), a room per purifier (only with more than one), then power.
    this.nodes.settings = button('Card appearance', 'mdi:dots-horizontal', () => this.openSettings(), 'segment settings');
    this.nodes.power = button('Turn the purifier on', 'mdi:power', () => void this.power(), 'segment power');
    const rooms = el('div', 'segmented room-switch');
    rooms.setAttribute('role', 'group');
    rooms.setAttribute('aria-label', 'Room and power');
    this.nodes.rooms = rooms;
    header.append(rooms);
    card.append(header);

    // Body: the air on the left, the purifier on the right
    const body = el('div', 'body');
    const read = el('div', 'read');
    this.nodes.status = el('div', 'status');
    this.nodes.status.setAttribute('role', 'status');
    this.nodes.detail = el('div', 'detail');
    const reading = el('div', 'reading');
    this.nodes.value = el('span', 'value', '—');
    this.nodes.unit = el('span', 'unit', 'µg/m³');
    reading.append(this.nodes.value, this.nodes.unit);
    this.nodes.caption = el('div', 'caption', 'PM2.5');

    // The band bar: four bands, the reading's own lit, with a needle where it sits.
    const quality = el('div', 'quality');
    quality.setAttribute('role', 'img');
    const bands = el('div', 'bands');
    this.nodes.bands = bands;
    BANDS.forEach((b, i) => {
      const segment = el('span', 'band');
      segment.dataset.tone = b.tone;
      const low = i ? BANDS[i - 1].to : 0;
      segment.title = i === 0 ? `${b.label}: up to ${b.to} µg/m³` : i === BANDS.length - 1 ? `${b.label}: over ${low} µg/m³` : `${b.label}: ${low}–${b.to} µg/m³`;
      bands.append(segment);
    });
    this.nodes.needle = el('span', 'needle');
    this.nodes.needle.setAttribute('aria-hidden', 'true');
    quality.append(bands, this.nodes.needle);
    this.nodes.quality = quality;
    this.nodes.pollutants = el('div', 'pollutants');
    read.append(this.nodes.status, this.nodes.detail, reading, this.nodes.caption, quality, this.nodes.pollutants);

    this.nodes.photo = el('img', 'photo');
    const fallback = el('div', 'photo-fallback');
    fallback.append(icon('mdi:air-purifier'));
    this.nodes.photoFallback = fallback;
    body.append(read, this.nodes.photo, fallback);
    card.append(body);

    // Controls: the mode, then the fan speed
    const controls = el('div', 'controls');
    const modeRow = el('div', 'control-row mode-row');
    modeRow.append(el('span', '', 'Mode'));
    const modes = el('div', 'segmented modes-group');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Purifier mode');
    this.nodes.modes = modes;
    modeRow.append(modes);

    // Only shown in Manual. Without it the mode row slides down into its place, so the card never changes size (purifier.css).
    const speedRow = el('div', 'control-row speed-row');
    this.nodes.speedRow = speedRow;
    speedRow.append(el('span', '', 'Fan'));
    const speeds = el('div', 'segmented speeds');
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', 'Fan speed');
    this.nodes.speeds = speeds;
    speedRow.append(speeds);
    controls.append(modeRow, speedRow);
    card.append(controls);

    // Footer: the sample note on the left, filter on the right
    const footer = el('footer');
    this.nodes.badge = el('span', 'badge', 'Sample data');
    this.nodes.badge.title = 'The purifier is not in Home Assistant yet, so the card shows sample readings.';
    const indicators = el('div', 'indicators');
    for (const [name, label] of [['filter', 'Filter']]) {
      const indicator = el('span', 'indicator');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      const text = el('span', '', label);
      indicator.append(dot, text);
      indicators.append(indicator);
      this.nodes[name + 'Dot'] = dot;
      this.nodes[name + 'Text'] = text;
      this.nodes[name + 'Indicator'] = indicator;
    }
    footer.append(this.nodes.badge, indicators);
    card.append(footer);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    card.append(this.nodes.error);

    this.root.append(this.appearanceSheet());
  }

  /** The appearance sheet: how big the photo is and where it sits, kept in this browser. */
  private appearanceSheet() {
    const sheet = el('dialog');
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Card appearance');
    const header = el('div', 'sheet-header');
    header.append(el('h3', '', 'Card appearance'), button('Close appearance settings', 'mdi:close', () => sheet.close()));
    sheet.append(header);
    const range = (label: string, min: string, max: string, save: (value: string) => void) => {
      const field = el('label');
      field.append(el('span', '', label));
      const input = el('input') as HTMLInputElement;
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = '5';
      input.setAttribute('aria-label', label);
      input.addEventListener('input', () => {
        save(input.value);
        savePrefs(this.key, this.preferences);
        syncRange(input);
        this.update();
      });
      field.append(input);
      sheet.append(field);
      return input;
    };
    this.sizeInput = range('Image size', '50', '180', (v) => (this.preferences.size = v));
    this.offsetInput = range('Vertical position', '-100', '100', (v) => (this.preferences.offsetY = v));
    sheet.append(el('p', 'sheet-note', 'Appearance saves on this browser.'));
    sheet.addEventListener('click', (e) => {
      if (e.target !== sheet) return;
      const r = sheet.getBoundingClientRect();
      const m = e as MouseEvent;
      if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) sheet.close();
    });
    return sheet;
  }

  private openSettings() {
    if (this.sizeInput) this.sizeInput.value = String(Math.round(this.imageScale * 100));
    if (this.offsetInput) this.offsetInput.value = String(this.offsetY);
    fillRanges(this.root);
    this.sheet?.showModal();
  }

  private update() {
    if (!this.nodes.card) return;
    const s = this.snapshot();
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : this.data?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;
    setAttr(this.nodes.card, 'class', `purifier ${dark ? 'dark' : 'light'} ${this.cardStyle === 'glass' ? 'glass' : 'signature'}`);
    setText(this.nodes.title, this.config.name || 'Air purifier');
    const maker = this.config.maker || 'Blueair';
    // With the switch the room is on it, so the maker line drops it.
    setText(this.nodes.maker, this.config.location && !this.rooms.length ? `${maker} · ${this.config.location}` : maker);
    this.renderRooms();

    // Photo: the device's own file if it is in the photos folder, else a generic one, else the icon.
    const photo = this.nodes.photo as HTMLImageElement;
    const files = [...(this.config.photo ? [this.config.photo] : []), 'blue-air-signature-large.webp', 'blueair-signature.webp', 'air-purifier.webp'];
    bindFirstPhoto(photo, files.map(photoUrl), this.nodes.photoFallback);
    setAttr(photo, 'alt', `Air purifier in ${this.config.location || this.config.name || 'this room'}`);
    setStyleProp(photo, 'transform-origin', 'center');
    setStyleProp(photo, 'transform', `translateY(${this.offsetY}px) scale(${this.imageScale})`);
    setStyleProp(this.nodes.photoFallback, 'transform', `translateY(${this.offsetY}px) scale(${this.imageScale})`);

    const level = band(s.pm25);
    const manual = MANUAL.has(s.mode);
    const months = filterMonths(s.filter, this.config.filter_months ?? FILTER_MONTHS);

    // Home Assistant is connected but cannot reach the purifier: it is offline, not a connection problem.
    const offline = !s.online && connected(this.data);
    const status = !s.online
      ? offline ? 'Offline' : 'Unavailable'
      : s.due
        ? 'Replace filter'
        : !s.on
          ? 'Off'
          : s.mode === 'night'
            ? 'Night mode'
            : s.mode === 'eco'
              ? 'Eco mode'
              : manual
                ? 'Manual'
                : level?.tone === 'good'
                  ? 'Clean air'
                  : level?.tone === 'fair'
                    ? 'Freshening up'
                    : level
                      ? 'Clearing the air'
                      : 'Purifying';
    const detail = !s.online
      ? offline ? 'Check its power and Wi-Fi connection' : 'Check the Home Assistant connection'
      : s.due
        ? Number.isFinite(s.filter)
          ? `Filter life is down to ${Math.round(s.filter)}%`
          : 'The filter has reached the end of its life'
        : !s.on
          ? 'Standby · fan not running'
          : [MODE_LABELS[s.mode] ?? '', manual && Number.isFinite(s.speed) ? `fan ${speedLabel(s.speed, s.speeds).toLowerCase()}` : 'fan follows the air']
              .filter(Boolean)
              .join(' · ');
    setText(this.nodes.status, status);
    setText(this.nodes.detail, detail);

    setText(this.nodes.value, Number.isFinite(s.pm25) ? String(Math.round(s.pm25)) : '—');
    setText(this.nodes.unit, Number.isFinite(s.pm25) ? 'µg/m³' : '');
    setText(this.nodes.caption, level ? `PM2.5 · ${level.label}` : 'PM2.5');

    // The band bar lights the reading's own band and leaves the rest quiet.
    setAttr(this.nodes.quality, 'aria-label', level ? `Air quality: ${level.label}, PM2.5 ${Math.round(s.pm25)} µg/m³` : 'Air quality: no reading');
    this.nodes.quality.classList.toggle('unknown', !level);
    for (const [i, segment] of [...this.nodes.bands.children].entries()) {
      (segment as HTMLElement).classList.toggle('lit', !!level && BANDS[i].tone === level.tone);
    }
    setStyleProp(this.nodes.needle, 'left', `${needle(s.pm25)}%`);
    this.nodes.needle.hidden = !level;

    const readings: string[] = [];
    if (Number.isFinite(s.pm1)) readings.push(`PM1 ${Math.round(s.pm1)}`);
    if (Number.isFinite(s.pm10)) readings.push(`PM10 ${Math.round(s.pm10)}`);
    if (Number.isFinite(s.voc)) readings.push(`tVOC ${Math.round(s.voc)} ppb`);
    if (Number.isFinite(s.temperature)) readings.push(`${s.temperature.toFixed(1)}°`);
    if (Number.isFinite(s.humidity)) readings.push(`${Math.round(s.humidity)}% RH`);
    setText(this.nodes.pollutants, readings.join(' · '));

    const busy = !s.online || this.pending;
    const power = this.nodes.power as HTMLButtonElement;
    power.disabled = busy;
    setAttr(power, 'aria-label', s.on ? 'Turn the purifier off' : 'Turn the purifier on');
    setAttr(power, 'title', s.on ? 'Turn the purifier off' : 'Turn the purifier on');
    setAttr(power, 'aria-pressed', String(s.on));
    power.classList.toggle('on', s.on);

    // Modes: Night, Manual, Automatic. Manual uses the device's own manual preset if it has one under another name;
    // without one it is still offered, and tapping it sets a speed, which puts the unit in manual.
    const manualPreset = s.modes.find((m) => MANUAL.has(m)) ?? 'manual_fan';
    const modes = MODES.map((m) => (m === 'manual_fan' ? manualPreset : m)).filter((m) => m === manualPreset || s.modes.includes(m));
    setChildren(this.nodes.modes, modes.join(), () => {
      this.modeButtons = modes.map((mode) => {
        const b = el('button', 'segment', MODE_LABELS[mode] ?? mode);
        b.type = 'button';
        b.dataset.value = mode;
        b.setAttribute('aria-label', `${MODE_LABELS[mode] ?? mode} mode`);
        b.addEventListener('click', () => void (MANUAL.has(mode) ? this.setManual(s.modes.includes(mode) ? mode : '') : this.setMode(mode)));
        return b;
      });
      // The device lock (the Blueair's child lock) sits at the end of the mode selector.
      const lock = el('button', 'segment lock') as HTMLButtonElement;
      lock.type = 'button';
      lock.addEventListener('click', () => void this.toggleLock());
      this.lockButton = lock;
      return [...this.modeButtons, lock];
    });
    for (const b of this.modeButtons) {
      const selected = s.on && (b.dataset.value === s.mode || (MANUAL.has(b.dataset.value || '') && manual));
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.disabled = busy;
    }
    if (this.lockButton) {
      const lock = this.lockButton;
      const label = s.lock ? 'Unlock the purifier buttons' : 'Lock the purifier buttons';
      setChildren(lock, String(s.lock), () => [icon(s.lock ? 'mdi:lock' : 'mdi:lock-open-variant-outline')]);
      lock.classList.toggle('selected', s.lock);
      setAttr(lock, 'aria-pressed', String(s.lock));
      setAttr(lock, 'aria-label', label);
      setAttr(lock, 'title', s.lock ? 'Purifier buttons locked' : 'Purifier buttons unlocked');
      lock.disabled = !s.online || this.pending || (!s.sample && !this.entity(this.ids.lock));
    }

    // Speeds: 1…n. Auto, Night and Eco set the speed themselves, so none is selected there;
    // tapping one moves the unit to Manual, which is what the integration does.
    const steps = Array.from({ length: s.speeds }, (_, i) => i + 1);
    setChildren(this.nodes.speeds, steps.join(), () => {
      this.speedButtons = steps.map((step) => {
        const b = el('button', 'segment', speedLabel(step, s.speeds));
        b.type = 'button';
        b.dataset.value = String(step);
        b.setAttribute('aria-label', `Fan speed ${speedLabel(step, s.speeds)}`);
        b.addEventListener('click', () => void this.setSpeed(step, s.speeds));
        return b;
      });
      return this.speedButtons;
    });
    for (const b of this.speedButtons) {
      const selected = s.on && manual && Number(b.dataset.value) === s.speed;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.disabled = busy;
    }
    // No speed selector: the mode row moves down into its slot and the speed row fades out (purifier.css).
    // The first render takes its place without animating; later changes slide and fade.
    // The reading and photo move down half as far, so they stay centred between the header and the controls.
    // Kept as attributes on the card: its class list is rewritten on every update.
    const noSpeed = !(s.on && manual);
    setAttr(this.nodes.card, 'data-speed', noSpeed ? 'off' : 'on');
    if (this.nodes.speedRow.inert !== noSpeed) this.nodes.speedRow.inert = noSpeed;
    if (!this.nodes.card.hasAttribute('data-animated')) requestAnimationFrame(() => this.nodes.card.setAttribute('data-animated', ''));

    // The dot says how the filter is doing; the percentage stays in the tooltip.
    this.mark('filter', s.due ? 'refill' : !Number.isFinite(s.filter) ? 'inactive' : s.filter <= 25 ? 'waiting' : 'ready', 'Filter',
      s.due ? 'Filter: replace now' : months ? `Filter: about ${months} ${months === 1 ? 'month' : 'months'} left` : Number.isFinite(s.filter) ? `Filter: ${Math.round(s.filter)}%` : 'Filter');

    this.nodes.badge.hidden = !s.sample;

    setText(this.nodes.error, this.error);
    this.nodes.error.hidden = !this.error;
  }

  /** The room switch: the appearance button, each purifier's room with a dot while it runs, then the power button. */
  private renderRooms() {
    const multi = this.rooms.length > 1;
    const name = (r: PurifierConfig) => r.location || r.name || String(this.entity(r.fan)?.attributes.friendly_name ?? (r.fan || '').replace(/^fan\./, '').replace(/_/g, ' '));
    setChildren(this.nodes.rooms, multi ? this.rooms.map((r) => r.fan + '=' + name(r)).join() : 'single', () => {
      this.roomButtons = (multi ? this.rooms : []).map((r) => {
        const b = el('button', 'segment tab');
        b.type = 'button';
        b.dataset.value = r.fan || '';
        const dot = el('span', 'run');
        dot.setAttribute('aria-hidden', 'true');
        b.append(dot, el('span', '', name(r)));
        b.title = `Show the purifier in ${name(r)}`;
        b.addEventListener('click', () => this.selectFan(r.fan || ''));
        return b;
      });
      return [this.nodes.settings, ...this.roomButtons, this.nodes.power];
    });
    for (const b of this.roomButtons) {
      const selected = b.dataset.value === this.config.fan;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.classList.toggle('running', this.entity(b.dataset.value)?.state === 'on');
      // A command for this purifier finishes before the card moves to another.
      b.disabled = this.pending && !selected;
    }
  }

  private mark(name: 'filter', state: string, text: string, label: string) {
    setAttr(this.nodes[name + 'Dot'], 'data-state', state);
    setText(this.nodes[name + 'Text'], text);
    setAttr(this.nodes[name + 'Indicator'], 'title', label);
    setAttr(this.nodes[name + 'Indicator'], 'aria-label', label);
  }

  /** Lets one command through every SWITCH_DELAY_MS; taps inside that gap are ignored. */
  private gate() {
    const now = Date.now();
    if (now - this.lastSwitch < SWITCH_DELAY_MS) return false;
    this.lastSwitch = now;
    return true;
  }

  private async perform(action: () => Promise<unknown>) {
    if (this.pending) return;
    this.pending = true;
    this.error = '';
    this.update();
    try {
      await action();
    } catch {
      this.error = 'Couldn\'t update the purifier. Try again.';
    } finally {
      this.pending = false;
      this.update();
    }
  }

  /**
   * True while there is nothing to command: no fan entity, no connection, or the sample is showing.
   * (Not called `inert`: HTMLElement already has that property, and Customise mode writes to it.)
   */
  private get noCommands() {
    return this.demo || !this.config.fan || !connected(this.data);
  }

  private async power() {
    if (this.demo) {
      this.demoState = { ...this.demoState, on: !this.demoState.on };
      this.update();
      return;
    }
    if (this.noCommands || !this.gate()) return;
    const on = this.entity(this.config.fan)?.state === 'on';
    await this.perform(() => this.data!.callService('fan', on ? 'turn_off' : 'turn_on', { entity_id: this.config.fan }));
  }

  private async setMode(mode: string) {
    if (this.demo) {
      // Night and Eco run the fan slowly; Auto picks its own speed, so the sample keeps the one it had.
      this.demoState = { ...this.demoState, on: true, mode, speed: mode === 'night' || mode === 'eco' ? 1 : this.demoState.speed };
      this.update();
      return;
    }
    if (this.noCommands || !this.gate()) return;
    await this.perform(async () => {
      if (this.entity(this.config.fan)?.state !== 'on') await this.data!.callService('fan', 'turn_on', { entity_id: this.config.fan });
      await this.data!.callService('fan', 'set_preset_mode', { entity_id: this.config.fan, preset_mode: mode });
    });
  }

  /** Manual: the device's manual preset if it has one, else a speed (the current one, or the slowest), which puts it in manual. */
  private async setManual(preset: string) {
    if (this.demo) {
      this.demoState = { ...this.demoState, on: true, mode: 'manual_fan', speed: Number.isFinite(this.demoState.speed) ? this.demoState.speed : 1 };
      this.update();
      return;
    }
    if (preset) return this.setMode(preset);
    const s = this.snapshot();
    return this.setSpeed(Number.isFinite(s.speed) ? s.speed : 1, s.speeds);
  }

  /** Device lock: the Blueair's child lock switch, which locks the buttons on the unit itself. */
  private async toggleLock() {
    if (this.demo) {
      this.demoState = { ...this.demoState, lock: !this.demoState.lock };
      this.update();
      return;
    }
    const id = this.ids.lock;
    if (this.noCommands || !this.entity(id) || !this.gate()) return;
    const on = this.entity(id)?.state === 'on';
    await this.perform(() => this.data!.callService('switch', on ? 'turn_off' : 'turn_on', { entity_id: id }));
  }

  /** A speed is always a manual speed: the integration takes the unit out of Auto, Night or Eco itself. */
  private async setSpeed(step: number, speeds: number) {
    if (this.demo) {
      this.demoState = { ...this.demoState, on: true, mode: 'manual_fan', speed: step };
      this.update();
      return;
    }
    if (this.noCommands || !this.gate()) return;
    const percentage = Math.round((step / speeds) * 100);
    await this.perform(() =>
      this.entity(this.config.fan)?.state === 'on'
        ? this.data!.callService('fan', 'set_percentage', { entity_id: this.config.fan, percentage })
        : this.data!.callService('fan', 'turn_on', { entity_id: this.config.fan, percentage }),
    );
  }
}

import { photo as photoUrl, bindPhoto } from './photos';
import { el, setText, button, connected, loadPrefs, savePrefs, setAttr, setChildren, type Hass } from './types';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import humidifier from './humidifier.css' with { type: 'text' };

/** Set under `humidifier:` in the home card (or passed directly when used on its own). The older `humidity:` key still works. */
export interface HumidifierConfig {
  /** Room humidity sensor, e.g. sensor.meter_pro_co2_a0_humidity */
  sensor: string;
  /** Every humidifier in this room, e.g. humidifier.living_room_humidifier_r */
  humidifiers: string[];
  /** Sensor holding the target humidity, written by the Anti-Condensation automation. */
  target?: string;
  /** Input boolean that holds the humidifiers off while set, e.g. input_boolean.laundry_drying. */
  hold?: string;
  /** Photo file name in the photos folder. Defaults to humidifier.webp. */
  photo?: string;
  /** Heading shown on the card. Defaults to "Humidifier". */
  name?: string;
  style?: 'signature' | 'glass';
  /** Room id this card belongs to, e.g. bedroom. The card shows on that room's page (default living_room). */
  room?: string;
  /** Room name shown next to "Philips", and on the room switch. Filled in by the home card from `room`. */
  location?: string;
  /**
   * Every room, for the room switch in the title bar. The home card fills this in on the overview; the card shows one
   * room at a time, picked on the switch. With one room (or none) there is no switch.
   */
  rooms?: HumidifierConfig[];
}

const SPEED_LABELS: Record<string, string> = { off: 'Off', sleep: 'Sleep', medium: 'Medium', high: 'High' };
const SPEED_RANK: Record<string, number> = { sleep: 1, medium: 2, high: 3 };
const HISTORY_MINUTES = 30;
const HISTORY_REFRESH_MS = 60_000;
const TICK_MS = 30_000;
/** Minimum gap between two mode switches, so rapid taps cannot send a stream of commands. */
const SWITCH_DELAY_MS = 500;
/** Length of the device's Quick Dry run in seconds: 4 h 45 min, set in the device firmware. */
const DRY_SECONDS = 4 * 3600 + 45 * 60;

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);
/** Water tank sensors (device class moisture): "on" = water present, "off" = empty. */
const isEmpty = (s?: string) => s === 'off' || s?.toLowerCase() === 'empty';
/** humidifier.living_room_humidifier_r → binary_sensor.living_room_humidifier_r_water_tank */
const waterSensor = (id: string) => id.replace(/^humidifier\./, 'binary_sensor.') + '_water_tank';

/**
 * Approximate minutes until `target` is reached, from the recent rise in humidity.
 * Returns undefined when there is too little history, the humidity is not rising, or the answer is far away.
 */
export function minutesToTarget(points: { t: number; v: number }[], now: number, current: number, target: number): number | undefined {
  const recent = points.filter((p) => p.t >= now - HISTORY_MINUTES * 60_000);
  if (recent.length < 3) return undefined;
  const x = recent.map((p) => (p.t - recent[0].t) / 60_000);
  const y = recent.map((p) => p.v);
  if (x[x.length - 1] < 5) return undefined;
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = y.reduce((a, b) => a + b, 0) / y.length;
  let cov = 0;
  let varx = 0;
  x.forEach((xi, i) => {
    cov += (xi - mx) * (y[i] - my);
    varx += (xi - mx) ** 2;
  });
  const slope = varx ? cov / varx : 0; // percentage points per minute
  if (slope < 0.02) return undefined;
  const eta = (target - current) / slope;
  return eta > 0 && eta <= 240 ? eta : undefined;
}

/** Appearance settings are kept under this key in the browser. It predates the rename, so saved settings carry over. */
const PREFS_KEY = 'flatwhite-humidity:';
/** The room last picked on the room switch (its humidity sensor), kept in the browser. */
const ROOM_KEY = 'flatwhite-humidifier';

/**
 * Humidifier card for the room's humidifiers (Philips, controlled through Home Assistant).
 *
 * Target humidity: read from `humidity.target`, normally an input_number that the
 * "Anti-Condensation & Quiet Control" automation writes every run. That automation
 * works out the target from the outdoor temperature, so the table lives there only.
 * The card displays the target, locks the speed buttons while the room is above it,
 * and estimates the minutes left to reach it.
 *
 * Without a usable target (not set, helper deleted, or unavailable) the card acts as a
 * plain controller: power and speed stay available, nothing is locked, there is no
 * minutes estimate, and the status is just On or Off. The card never switches the
 * humidifiers on or off by itself; that is the automation's job.
 */
export class FlatwhiteHumidifierCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: HumidifierConfig = { sensor: '', humidifiers: [] };
  /** The rooms on the switch (two or more), each a full room config; empty without a switch. */
  private rooms: HumidifierConfig[] = [];
  /** What the card was given, so a room picked on the switch keeps its style and name. */
  private base: HumidifierConfig = { sensor: '', humidifiers: [] };
  /** Whether the room was picked with Home Assistant's states at hand (to start on a running room). */
  private pickedLive = false;
  private roomButtons: HTMLButtonElement[] = [];
  private data?: Hass;
  private pending = false;
  private error = '';
  private timer?: ReturnType<typeof setInterval>;
  private timerPeriod = 0;
  private nodes: Record<string, HTMLElement> = {};
  private speeds: HTMLButtonElement[] = [];
  private history: { t: number; v: number }[] = [];
  private historyAt = 0;
  private historyBusy = false;
  private preferences: Record<string, string> = {};
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  private offsetInput?: HTMLInputElement;
  private lastSwitch = 0;
  /** True while Laundry Mode is switching to Quick Dry, so the card shows Quick Dry before the device reports it. */
  private starting = false;
  /** True from the moment Quick Dry is switched off until the device reports it, so the countdown clears at once. */
  private leaving = false;

  setConfig(config: HumidifierConfig) {
    const rooms = (config.rooms ?? []).filter((r) => r.sensor && r.humidifiers?.length);
    this.rooms = rooms.length > 1 ? rooms : [];
    // With a switch only the card-wide settings carry over, so a room never borrows another room's target or hold.
    this.base = this.rooms.length ? { sensor: '', humidifiers: [], style: config.style, name: config.name } : { ...config, rooms: undefined };
    this.pickedLive = !!this.data;
    this.useRoom(this.rooms.length ? this.pick() : config);
  }

  /**
   * The room to show: the one picked last on this browser if it is still on the switch, else the first whose
   * humidifiers are running, else the first.
   */
  private pick(): HumidifierConfig {
    const saved = loadPrefs(ROOM_KEY).room;
    return (
      this.rooms.find((r) => r.sensor === saved) ??
      this.rooms.find((r) => r.humidifiers.some((id) => this.entity(id)?.state === 'on')) ??
      this.rooms[0]
    );
  }

  /** Shows one room: its settings over what the card was given. */
  private useRoom(room: HumidifierConfig) {
    const config: HumidifierConfig = { ...this.base, ...room, style: room.style ?? this.base.style, name: room.name ?? this.base.name, rooms: undefined };
    if (!config.sensor?.startsWith('sensor.')) throw new Error('Set the room humidity sensor (sensor.…).');
    if (!Array.isArray(config.humidifiers) || !config.humidifiers.length || config.humidifiers.some((id) => !id.startsWith('humidifier.')))
      throw new Error("List the room's humidifiers (humidifier.…).");
    const changed = this.config.sensor !== config.sensor || this.config.humidifiers.join() !== config.humidifiers.join();
    this.config = { ...config };
    this.preferences = loadPrefs(PREFS_KEY + config.sensor);
    if (changed) {
      this.history = [];
      this.historyAt = 0;
      this.starting = false;
      this.leaving = false;
      this.error = '';
    }
    this.ensureDOM();
    this.update();
  }

  set hass(value: Hass) {
    this.data = value;
    // Picked before Home Assistant's states were here: pick again now, once, so the card can start on a running room.
    if (this.rooms.length && !this.pickedLive) {
      this.pickedLive = true;
      const room = this.pick();
      if (room.sensor !== this.config.sensor) this.useRoom(room);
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
  disconnectedCallback() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.timerPeriod = 0;
  }
  getCardSize() {
    return 7;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 };
  }

  static getStubConfig(hass: Hass) {
    const ids = Object.keys(hass.states);
    const humidifiers = ids.filter((id) => id.startsWith('humidifier.')).slice(0, 2);
    return {
      sensor: ids.find((id) => id.startsWith('sensor.') && /humidity/.test(id)) || 'sensor.room_humidity',
      humidifiers: humidifiers.length ? humidifiers : ['humidifier.room_humidifier'],
      style: 'signature',
    };
  }

  private entity(id?: string) {
    return id ? this.data?.states[id] : undefined;
  }
  private get cardStyle() {
    return this.config.style || 'signature';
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
  private openSettings() {
    if (this.sizeInput) this.sizeInput.value = String(Math.round(this.imageScale * 100));
    if (this.offsetInput) this.offsetInput.value = String(this.offsetY);
    this.sheet?.showModal();
  }
  /** Target humidity in %, read from the `target` entity, or NaN when it is not set, unavailable or 0. */
  private get target(): number {
    if (!this.config.target) return NaN;
    const t = num(this.entity(this.config.target)?.state);
    return t > 0 ? t : NaN; // 0 is not a real target: treat it as no target
  }
  /** True while the `hold` flag is on, e.g. laundry is drying in the room. */
  private get held() {
    return !!this.config.hold && this.entity(this.config.hold)?.state === 'on';
  }
  /** The device's own Quick Dry switch, e.g. switch.bedroom_humidifier_quickdry_mode. Turned on with drying, off when it ends. */
  private get dryingSwitch() {
    return (this.config.humidifiers[0] ?? '').replace(/^humidifier\./, 'switch.') + '_quickdry_mode';
  }
  /** Filter drying is running while the device's Quick Dry switch is on. The device switches it off by itself when the room is dry. */
  private get filterDrying() {
    return this.entity(this.dryingSwitch)?.state === 'on' && !this.leaving;
  }
  /** Manual mode flag, e.g. input_boolean.bedroom_humidifier_manual: the card's speed buttons drive the unit. */
  private get manualFlag() {
    return (this.config.humidifiers[0] ?? '').replace(/^humidifier\./, 'input_boolean.') + '_manual';
  }
  private get manual() {
    return this.entity(this.manualFlag)?.state === 'on';
  }
  private get running() {
    return this.config.humidifiers.filter((id) => this.entity(id)?.state === 'on');
  }
  /** Fastest speed among the running humidifiers, or 'off'. */
  private get speed(): string {
    const modes = this.running.map((id) => String(this.entity(id)?.attributes.mode ?? 'on'));
    if (!modes.length) return 'off';
    return modes.reduce((best, m) => ((SPEED_RANK[m] ?? 0) > (SPEED_RANK[best] ?? 0) ? m : best));
  }
  private get waterLow() {
    return this.config.humidifiers.filter((id) => isEmpty(this.entity(waterSensor(id))?.state));
  }
  private get waterKnown() {
    return this.config.humidifiers.some((id) => valid(this.entity(waterSensor(id))?.state));
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + humidifier;
    this.root.append(style);
    const card = el('ha-card' as any, 'humidifier') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    // Header
    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    this.nodes.maker = el('span', 'maker', 'Philips');
    heading.append(this.nodes.title, this.nodes.maker);
    header.append(heading);
    // The room switch: the appearance button (shown on hover), a room per humidifier room (only with more than one),
    // then the power button at its end.
    this.nodes.settings = button('Card appearance', 'mdi:dots-horizontal', () => this.openSettings(), 'segment settings');
    this.nodes.power = button('Turn humidifiers on', 'mdi:power', () => void this.power(), 'segment power');
    const rooms = el('div', 'segmented room-switch');
    rooms.setAttribute('role', 'group');
    rooms.setAttribute('aria-label', 'Room and power');
    this.nodes.rooms = rooms;
    header.append(rooms);
    card.append(header);

    // Body: reading on the left, photo on the right
    const body = el('div', 'body');
    const read = el('div', 'read');
    this.nodes.status = el('div', 'status');
    this.nodes.status.setAttribute('role', 'status');
    this.nodes.detail = el('div', 'detail');
    const reading = el('div', 'reading');
    this.nodes.value = el('span', 'value', '—');
    this.nodes.unit = el('span', 'unit', '%');
    reading.append(this.nodes.value, this.nodes.unit);
    this.nodes.caption = el('div', 'caption', 'Target humidity');
    read.append(this.nodes.status, this.nodes.detail, reading, this.nodes.caption);
    this.nodes.photo = el('img', 'photo');
    body.append(read, this.nodes.photo);
    card.append(body);

    // Controls: speed
    const controls = el('div', 'controls');
    const speedRow = el('div', 'control-row');
    speedRow.append(el('span', '', 'Speed'));
    const segmented = el('div', 'segmented speeds');
    segmented.setAttribute('role', 'group');
    segmented.setAttribute('aria-label', 'Humidifier speed');
    this.speeds = ['off', 'sleep', 'medium', 'high'].map((value) => {
      const b = el('button', 'segment', SPEED_LABELS[value]);
      b.type = 'button';
      b.dataset.value = value;
      b.setAttribute('aria-label', `Speed ${SPEED_LABELS[value]}`);
      b.addEventListener('click', () => void this.setSpeed(value));
      return b;
    });
    // Shown instead of the manual speeds while a target is available. The automation picks the speed.
    // The selected item reads Automatic. The speed item stays unselected.
    this.nodes.automatic = el('button', 'segment selected', 'Automatic');
    this.nodes.automatic.setAttribute('aria-pressed', 'true');
    this.nodes.autoSpeed = el('button', 'segment', '');
    this.nodes.autoSpeed.setAttribute('aria-pressed', 'false');
    // Tapping Automatic cycles: Laundry Mode, then Filter drying, then back to Automatic.
    this.nodes.automatic.addEventListener('click', () => void this.cycleAutomatic());
    // Locked without the disabled attribute, so the items keep their normal look.
    for (const b of [this.nodes.automatic, this.nodes.autoSpeed]) {
      (b as HTMLButtonElement).type = 'button';
      b.setAttribute('aria-disabled', 'true');
      b.style.display = 'none';
    }
    segmented.replaceChildren(...this.speeds, this.nodes.autoSpeed, this.nodes.automatic);
    speedRow.append(segmented);
    controls.append(speedRow);
    card.append(controls);

    // Footer: water dot
    const footer = el('footer');
    const waterIndicator = el('span', 'indicator');
    this.nodes.waterDot = el('span', 'dot');
    this.nodes.waterDot.setAttribute('aria-hidden', 'true');
    waterIndicator.append(this.nodes.waterDot, el('span', '', 'Water'));
    this.nodes.waterIndicator = waterIndicator;
    footer.append(waterIndicator);
    card.append(footer);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    card.append(this.nodes.error);

    const sheet = el('dialog');
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Card appearance');
    const sheetHeader = el('div', 'sheet-header');
    sheetHeader.append(el('h3', '', 'Card appearance'), button('Close appearance settings', 'mdi:close', () => sheet.close()));
    sheet.append(sheetHeader);
    const sizeLabel = el('label');
    sizeLabel.append(el('span', '', 'Image size'));
    const sizeRange = el('input') as HTMLInputElement;
    sizeRange.type = 'range';
    sizeRange.min = '50';
    sizeRange.max = '180';
    sizeRange.step = '5';
    sizeRange.setAttribute('aria-label', 'Image size');
    sizeRange.addEventListener('input', () => {
      this.preferences.size = sizeRange.value;
      savePrefs(PREFS_KEY + this.config.sensor, this.preferences);
      this.update();
    });
    this.sizeInput = sizeRange;
    sizeLabel.append(sizeRange);
    sheet.append(sizeLabel);
    const offsetLabel = el('label');
    offsetLabel.append(el('span', '', 'Vertical position'));
    const offsetRange = el('input') as HTMLInputElement;
    offsetRange.type = 'range';
    offsetRange.min = '-100';
    offsetRange.max = '100';
    offsetRange.step = '5';
    offsetRange.setAttribute('aria-label', 'Vertical position');
    offsetRange.addEventListener('input', () => {
      this.preferences.offsetY = offsetRange.value;
      savePrefs(PREFS_KEY + this.config.sensor, this.preferences);
      this.update();
    });
    this.offsetInput = offsetRange;
    offsetLabel.append(offsetRange);
    sheet.append(offsetLabel);
    sheet.append(el('p', 'sheet-note', 'Appearance saves on this browser.'));
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) {
        const r = sheet.getBoundingClientRect();
        const m = e as MouseEvent;
        if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) sheet.close();
      }
    });
    this.root.append(sheet);
  }

  private update() {
    if (!this.nodes.card || !this.config.sensor) return;
    const h = this.data;
    const roomState = this.entity(this.config.sensor)?.state;
    // A humidifier that Home Assistant cannot reach reports unavailable: show it as offline, not as standby.
    const unitsOnline = this.config.humidifiers.some((id) => valid(this.entity(id)?.state));
    const online = connected(h) && valid(roomState) && unitsOnline;
    const unitOffline = connected(h) && valid(roomState) && !unitsOnline;
    const current = num(roomState);
    const target = this.target;
    const on = this.running.length > 0;
    const speed = this.speed;
    const low = this.waterLow;
    const now = Date.now();
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : h?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;

    this.nodes.card.className = `humidifier ${dark ? 'dark' : 'light'} ${this.cardStyle === 'glass' ? 'glass' : 'signature'}`;
    setText(this.nodes.title, this.config.name || 'Humidifier');
    // With the switch the room is on it, so the maker line drops it.
    setText(this.nodes.maker, this.config.location && !this.rooms.length ? `Philips · ${this.config.location}` : 'Philips');
    this.renderRooms();

    const photo = this.nodes.photo as HTMLImageElement;
    bindPhoto(photo, photoUrl(this.config.photo || 'humidifier.webp'));
    photo.alt = `Humidifier in ${this.config.location || this.config.name || 'this room'}`;
    photo.style.transformOrigin = 'center';
    photo.style.transform = `translateY(${this.offsetY}px) scale(${this.imageScale})`;

    // Countdown: only while running, only when more than 2 points short of the target.
    const gap = target - current;
    // Manual has no target, so there is no countdown to it either.
    const wantsTrend = online && on && !this.manual && Number.isFinite(gap) && gap > 2;
    if (wantsTrend) this.refreshHistory();
    const eta = wantsTrend ? minutesToTarget(this.history, now, current, target) : undefined;

    // Without a target the card is only a controller, so the status says just On or Off.
    const hasTarget = Number.isFinite(target);
    // The hold flag (laundry drying) keeps the humidifiers off, so say so while they are off.
    const held = this.held;
    if (this.entity(this.dryingSwitch)?.state !== 'on') this.leaving = false;
    const filter = this.filterDrying || this.starting;
    // During drying the tank is expected to be empty, and in Laundry Mode the status keeps its normal text, so no refill reminder.
    const refill = low.length > 0 && !filter && !held;
    // An empty tank still means no speed, in Laundry Mode too (only drying is exempt).
    const noWater = low.length > 0 && !filter;
    const status = !online
      ? unitOffline ? 'Offline' : 'Unavailable'
      : refill
        ? 'Refill water'
        : filter
          ? 'Quick dry'
        : this.manual
          ? 'Manual mode'
        : held && !on
          ? 'Paused'
        : !hasTarget
          ? on ? 'On' : 'Off'
          : !on
            ? 'Standby'
            : gap < 0 ? 'Above target' : gap === 0 ? 'At target' : gap <= 2 ? 'Almost there' : 'Humidifying';
    let detail = '';
    // Went offline while running (set by the "Humidifier offline while running" automation): unmanaged, it keeps humidifying.
    const lostRunning = this.config.humidifiers.some((id) => this.entity(id.replace(/^humidifier\./, 'input_boolean.') + '_offline_running')?.state === 'on');
    if (unitOffline && lostRunning) detail = 'Went offline while running · it may keep humidifying';
    else if (unitOffline) detail = 'Check its power and Wi-Fi connection';
    else if (!online) detail = 'Check the Home Assistant connection';
    else if (refill) detail = 'Fill the water tank to continue';
    else if (held && !on && !filter) detail = 'Paused while the laundry dries';
    else if (eta !== undefined) detail = `About ${Math.max(1, Math.round(eta))} min to ${target}%`;
    setText(this.nodes.status, status);
    setText(this.nodes.detail, detail);

    // Filter drying: the device stops by itself when the room is dry, so count down from 4:45 instead of showing the humidity.
    // The run started when Quick Dry switched on, so its last_changed time is the reference.
    if (filter) {
      const since = Date.parse(String(this.entity(this.dryingSwitch)?.last_changed ?? ''));
      // The device runs Quick Dry for 4 h 45 min (firmware), so the countdown starts there.
      const left = Number.isFinite(since) ? Math.max(0, Math.ceil((DRY_SECONDS * 1_000 - (now - since)) / 1_000)) : DRY_SECONDS;
      const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
      setText(this.nodes.value, left > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : 'Overtime');
      setText(this.nodes.unit, '');
    } else {
      setText(this.nodes.value, Number.isFinite(current) ? String(current) : '—');
      setText(this.nodes.unit, Number.isFinite(current) ? '%' : '');
    }
    // In hold mode and in Manual the target is hidden, so the caption is empty.
    setText(this.nodes.caption,
      filter ? 'Stops when dry' : (held && !on) || this.manual ? '' : hasTarget ? `Target humidity ${target}%` : 'Room humidity');

    // Above target the humidifiers are meant to stay off, so the speed buttons are locked.
    // Filter drying runs with Manual switched on, but it is shown as Filter drying, not Manual.
    // In Manual the speed buttons drive the unit, so the target lock does not apply.
    const manual = this.manual && !filter;
    const aboveTarget = hasTarget && gap < 0 && !manual;
    const busy = !online || this.pending;
    const power = this.nodes.power as HTMLButtonElement;
    // While the hold is on the humidifiers stay off, so the power button is inactive.
    power.disabled = busy || !this.config.humidifiers.length || (held && !on);
    power.setAttribute('aria-label', on ? 'Turn humidifiers off' : 'Turn humidifiers on');
    power.title = on ? 'Turn humidifiers off' : 'Turn humidifiers on';
    power.setAttribute('aria-pressed', String(on));
    power.classList.toggle('on', on);

    for (const b of this.speeds) {
      const selected = b.dataset.value === speed;
      b.classList.toggle('selected', selected);
      b.setAttribute('aria-pressed', String(selected));
      b.disabled = busy || aboveTarget || noWater;
    }
    // Offline (or no Home Assistant), the speed isn't known: the row says so in a single item instead of showing Off.
    const unknown = !online;
    // With a target: the cruise control item (selected) and the speed the automation has set.
    this.nodes.automatic.style.display = hasTarget && !unknown ? '' : 'none';
    // Automatic always reads Automatic; Laundry Mode, Filter drying and Manual show their own state.
    setText(this.nodes.automatic, !hasTarget
      ? 'Automatic'
      : manual
        ? 'Manual'
        : filter
          ? 'Filter drying'
          : held
            ? 'Laundry mode'
            : 'Automatic');
    this.nodes.automatic.setAttribute('aria-disabled', String(busy));
    this.nodes.automatic.setAttribute('aria-pressed', String(held || filter || manual));
    // The speed buttons show without a target, and with a target only in Manual.
    // With no water (and not drying, where the tank is expected to be empty) the speed row says so instead of offering speeds.
    const single = unknown || (hasTarget && !manual) || noWater;
    this.nodes.autoSpeed.style.display = single ? '' : 'none';
    setText(this.nodes.autoSpeed, unknown ? (unitOffline ? 'Offline' : 'Unavailable') : noWater ? 'No water' : SPEED_LABELS[speed] ?? 'On');
    for (const b of this.speeds) b.style.display = single ? 'none' : '';

    const waterState = !this.waterKnown ? 'Unavailable' : low.length ? 'Refill needed' : 'OK';
    this.mark('water', low.length ? 'refill' : this.waterKnown ? 'ready' : 'inactive', `Water: ${waterState}`);
    // Hidden while drying, but it keeps its space so the card does not change size.
    this.nodes.waterIndicator.style.visibility = filter ? 'hidden' : '';

    setText(this.nodes.error, this.error);
    this.nodes.error.hidden = !this.error;

    // Re-render every second while drying so the seconds count, and every 30 s while running so the minutes-to-target estimate stays current.
    const period = filter ? 1_000 : TICK_MS;
    if (online && (on || filter) && this.isConnected) {
      if (this.timerPeriod !== period) {
        if (this.timer) clearInterval(this.timer);
        this.timer = setInterval(() => this.update(), period);
        this.timerPeriod = period;
      }
    } else if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.timerPeriod = 0;
    }
  }

  /** The room switch: each room with a dot while its humidifiers run, then the power button. */
  private renderRooms() {
    const multi = this.rooms.length > 1;
    const name = (r: HumidifierConfig) => r.location || r.name || r.sensor.replace(/^sensor\./, '').replace(/_/g, ' ');
    setChildren(this.nodes.rooms, multi ? this.rooms.map((r) => r.sensor + '=' + name(r)).join() : 'single', () => {
      this.roomButtons = (multi ? this.rooms : []).map((r) => {
        const b = el('button', 'segment tab');
        b.type = 'button';
        b.dataset.value = r.sensor;
        const dot = el('span', 'run');
        dot.setAttribute('aria-hidden', 'true');
        b.append(dot, el('span', '', name(r)));
        b.title = `Show the humidifier in ${name(r)}`;
        b.addEventListener('click', () => this.selectRoom(r.sensor));
        return b;
      });
      return [this.nodes.settings, ...this.roomButtons, this.nodes.power];
    });
    for (const b of this.roomButtons) {
      const room = this.rooms.find((r) => r.sensor === b.dataset.value);
      const selected = b.dataset.value === this.config.sensor;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.classList.toggle('running', !!room?.humidifiers.some((id) => this.entity(id)?.state === 'on'));
      // A command for this room (Filter drying takes several steps) finishes before the card moves to another.
      b.disabled = this.pending && !selected;
    }
  }

  /** Switches to the room with this humidity sensor, if it is on the switch (also used by the overview's capsules). */
  selectRoom(sensor: string) {
    const room = this.rooms.find((r) => r.sensor === sensor);
    if (!room || this.pending || sensor === this.config.sensor) return;
    savePrefs(ROOM_KEY, { room: sensor });
    this.useRoom(room);
  }

  private mark(name: 'water', state: string, label: string) {
    this.nodes[name + 'Dot'].dataset.state = state;
    this.nodes[name + 'Indicator'].title = label;
    this.nodes[name + 'Indicator'].setAttribute('aria-label', label);
  }

  /** Loads the last 30 minutes of room humidity from the recorder, at most once a minute. */
  private refreshHistory() {
    const hass = this.data;
    if (this.historyBusy || !hass?.callWS || Date.now() - this.historyAt < HISTORY_REFRESH_MS) return;
    this.historyBusy = true;
    this.historyAt = Date.now();
    const id = this.config.sensor;
    const start = new Date(Date.now() - HISTORY_MINUTES * 60_000).toISOString();
    hass
      .callWS({ type: 'history/history_during_period', start_time: start, entity_ids: [id], minimal_response: true, no_attributes: true })
      .then((result: any) => {
        if (id !== this.config.sensor) return; // the room changed while this was loading
        this.history = (result?.[id] ?? [])
          .map((row: any) => ({
            t: typeof row.lu === 'number' ? row.lu * 1000 : Date.parse(row.last_changed ?? row.last_updated),
            v: Number(row.s ?? row.state),
          }))
          .filter((p: { t: number; v: number }) => Number.isFinite(p.t) && Number.isFinite(p.v));
      })
      .catch(() => {
        this.history = [];
      })
      .finally(() => {
        this.historyBusy = false;
        this.update();
      });
  }

  private async perform(action: () => Promise<unknown>) {
    if (this.pending) return;
    this.pending = true;
    this.error = '';
    this.update();
    try {
      await action();
    } catch {
      this.error = 'Couldn\'t update the humidifiers. Try again.';
    } finally {
      this.pending = false;
      this.update();
    }
  }

  private async power() {
    if (!connected(this.data)) return;
    const on = this.running.length > 0;
    await this.perform(() =>
      this.data!.callService('humidifier', on ? 'turn_off' : 'turn_on', { entity_id: this.config.humidifiers }),
    );
  }

  /** Lets one mode switch through every SWITCH_DELAY_MS; taps inside that gap are ignored. */
  private gate() {
    const now = Date.now();
    if (now - this.lastSwitch < SWITCH_DELAY_MS) return false;
    this.lastSwitch = now;
    return true;
  }

  /**
   * Automatic → Laundry Mode (hold on) → Filter drying (Manual on, unit on at high, Quick Dry on) → Manual → Automatic.
   * Only on cards with a `hold`.
   */
  private async cycleAutomatic() {
    if (!connected(this.data) || this.pending || !this.config.hold || !this.gate()) return;
    const hold = this.config.hold;
    const flag = this.manualFlag;
    const manual = this.manual;
    const laundry = this.held;
    const filter = this.filterDrying;
    await this.perform(async () => {
      if (filter) {
        // Filter drying → Manual: the timer stops, Manual (already on) stays. Manual always starts on Sleep.
        const running = this.running.length > 0;
        // Leaving drying: the countdown clears straight away, before the device reports Quick Dry off.
        this.leaving = true;
        this.update();
        try {
          await this.data!.callService('switch', 'turn_off', { entity_id: this.dryingSwitch });
        } catch (err) {
          this.leaving = false;
          throw err;
        }
        if (!running) return;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        // With no water there is nothing to run on sleep, so the unit goes off instead.
        if (this.waterLow.length) return this.data!.callService('humidifier', 'turn_off', { entity_id: this.config.humidifiers });
        return this.data!.callService('humidifier', 'set_mode', { entity_id: this.config.humidifiers, mode: 'sleep' });
      }
      if (manual) {
        // Manual → Automatic. With no water the unit is switched off, not left to run on the automation.
        if (this.waterLow.length && this.running.length) await this.data!.callService('humidifier', 'turn_off', { entity_id: this.config.humidifiers });
        return this.data!.callService('input_boolean', 'turn_off', { entity_id: flag });
      }
      if (laundry) {
        // Laundry Mode → Filter drying. The unit must be on first, then Quick Dry goes on, so the card shows Quick Dry
        // straight away and never Manual controls. Then Manual goes on and the hold comes off, so the automation
        // cannot switch the unit off. The device needs a short pause before each step.
        this.starting = true;
        this.update(); // Quick Dry shows at once, before the device reports it
        try {
        await this.data!.callService('humidifier', 'turn_on', { entity_id: this.config.humidifiers });
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await this.data!.callService('switch', 'turn_on', { entity_id: this.dryingSwitch });
        // Quiet the unit first: its beep is switched off straight after Quick Dry starts. Units with no water are skipped.
        const beeping = this.config.humidifiers.filter((id) => !isEmpty(this.entity(waterSensor(id))?.state));
        if (beeping.length) await this.data!.callService('switch', 'turn_off', { entity_id: beeping.map((id) => id.replace(/^humidifier\./, 'switch.') + '_beep') });
        await this.data!.callService('input_boolean', 'turn_on', { entity_id: flag });
        await this.data!.callService('input_boolean', 'turn_off', { entity_id: hold });
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await this.data!.callService('humidifier', 'set_mode', { entity_id: this.config.humidifiers, mode: 'high' });
        } finally {
          this.starting = false;
        }
        return;
      }
      return this.data!.callService('input_boolean', 'turn_on', { entity_id: hold }); // Automatic → Laundry Mode
    });
  }

  private async setSpeed(value: string) {
    if (!connected(this.data)) return;
    if (this.waterLow.length && !this.filterDrying) return; // no water: no speed
    if (!this.manual && Number.isFinite(this.target) && num(this.entity(this.config.sensor)?.state) > this.target) return; // above target: speed is locked
    if (!this.gate()) return;
    const ids = this.config.humidifiers;
    await this.perform(async () => {
      if (value === 'off') return this.data!.callService('humidifier', 'turn_off', { entity_id: ids });
      if (!this.running.length) {
        await this.data!.callService('humidifier', 'turn_on', { entity_id: ids });
        await new Promise((resolve) => setTimeout(resolve, 2000)); // the automation waits here too
      }
      await this.data!.callService('humidifier', 'set_mode', { entity_id: ids, mode: value });
    });
  }
}

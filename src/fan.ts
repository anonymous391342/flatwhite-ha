import { photo as photoUrl, bindFirstPhoto } from './photos';
import { el, button, icon, connected, loadPrefs, savePrefs, setAttr, setChildren, setStyleProp, setText, fillRanges, syncRange, type Hass } from './types';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import fanCss from './fan.css' with { type: 'text' };

/** One fan under `fans:` in the home card. Every other entity is derived from the fan's own id. */
export interface FanEntry {
  /** The fan entity, e.g. fan.living_room_air_circulator. */
  fan: string;
  /** Room id, e.g. bedroom. Defaults to the fan's area in Home Assistant. */
  room?: string;
  /** Name on the fan's tab. Filled in by the home card from the room's name. */
  location?: string;
  /** Overrides for the derived entities: sensor.…_temperature, switch.…_child_lock, switch.…_horizontal_oscillation,
   *  switch.…_vertical_oscillation and number.…_timer_off. */
  temperature?: string;
  lock?: string;
  horizontal?: string;
  vertical?: string;
  timer?: string;
  /**
   * A timer helper an automation starts when it runs the fan for a set time, e.g. timer.living_room_air_circulator_off
   * (the default: the fan's object id + _off). While it runs, the card and the overview count down to when it ends.
   */
  countdown?: string;
  /** Photo file name in the photos folder for this fan. */
  photo?: string;
}

/** The card holds every fan; with more than one, tabs switch between them. */
export interface FanCardConfig {
  fans: (FanEntry | string)[];
  /** Heading shown on the card. Defaults to "Fan". */
  name?: string;
  /** Maker shown under the heading. Defaults to "Dreo". */
  maker?: string;
  /** Photo file name in the photos folder. Tried before dreo-air-circulator.webp and fan.webp. */
  photo?: string;
  style?: 'signature' | 'glass';
}

/** The Dreo air circulator's presets, as the Dreo integration names them. */
export const MODE_LABELS: Record<string, string> = { normal: 'Normal', natural: 'Natural', sleep: 'Sleep', auto: 'Auto', turbo: 'Turbo', custom: 'Custom' };
/** The modes the card offers, in this order. Turbo and Custom are left out, but shown when the fan is in them. */
const MODES = ['normal', 'natural', 'sleep', 'auto'];
/** Modes that pick their own speed, so the speed row hides. */
const SELF_SPEED = new Set(['auto', 'turbo']);
/** The DR-HAF003S has eight speeds (percentage_step 12.5). */
const SPEEDS = 8;
/** What the timer button steps through, in minutes. */
export const TIMER_STEPS = [30, 60, 120, 240, 480];
const SWITCH_DELAY_MS = 500;
/** How long a tap's result shows before Home Assistant has confirmed it; after that the card goes back to what HA reports. */
const EXPECT_MS = 5000;

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);

/** A fan's speed (1…speeds) from its percentage, or NaN when it reports none. */
export function speedOf(percentage: unknown, speeds: number): number {
  return typeof percentage === 'number' && percentage > 0 ? Math.min(speeds, Math.max(1, Math.round((percentage / 100) * speeds))) : NaN;
}
/**
 * The percentage to send for a speed. Rounded down: Home Assistant takes a whole number and maps it back up with
 * a ceiling, so 3 of 8 must go as 37 (37.5 rounded up to 38 would come back as speed 4).
 */
export function percentageOf(step: number, speeds: number): number {
  return Math.floor((step * 100) / speeds);
}
/** The next timer after `minutes`: the first longer step, and off again after the longest. */
export function nextTimer(minutes: number): number {
  return TIMER_STEPS.find((m) => m > (Number.isFinite(minutes) ? minutes : 0)) ?? 0;
}
/** 80 → "1 h 20 min", 45 → "45 min", 120 → "2 h". */
export function duration(minutes: number): string {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`;
}

export const fanEntry = (f: FanEntry | string): FanEntry => (typeof f === 'string' ? { fan: f } : f);

/** Seconds per turn of a spinning fan glyph: about 2.4 s at the slowest speed, 0.5 s at the fastest. */
export function turnSeconds(speed: number, speeds: number): number {
  const s = Number.isFinite(speed) ? speed : Math.ceil(speeds / 2);
  return Math.round((2.4 - (1.9 * (s - 1)) / Math.max(1, speeds - 1)) * 100) / 100;
}

/** The countdown timer for a fan: the entry's own, else timer.<fan object id>_off. */
export const countdownId = (f: FanEntry) => f.countdown ?? `timer.${f.fan.replace(/^fan\./, '')}_off`;

/**
 * Whole minutes left on a running timer helper (rounded up, so the last minute reads 1 min), or undefined when it is
 * not running. A timer reports when it ends in `finishes_at` while active.
 */
export function minutesLeft(timer: { state: string; attributes: Record<string, any> } | undefined, now = Date.now()): number | undefined {
  if (timer?.state !== 'active') return undefined;
  const end = Date.parse(String(timer.attributes.finishes_at ?? ''));
  if (!Number.isFinite(end)) return undefined;
  return Math.max(1, Math.ceil((end - now) / 60_000));
}

/** Everything the card shows about one fan. */
interface Snapshot {
  online: boolean;
  on: boolean;
  mode: string;
  modes: string[];
  speed: number;
  speeds: number;
  temperature: number;
  unit: string;
  horizontal: boolean;
  vertical: boolean;
  /** Whether each swing has a switch (or, for side to side, the fan's own oscillate). */
  canHorizontal: boolean;
  canVertical: boolean;
  timer: number;
  canTimer: boolean;
  /** Minutes left on the automation's countdown timer (countdownId), when it runs. */
  autoOff: number | undefined;
  lock: boolean;
  canLock: boolean;
}

/**
 * Fan card for Dreo air circulators (DR-HAF003S and similar), controlled through the Dreo integration: a fan entity
 * with Normal, Natural, Sleep, Auto and Turbo presets and eight speeds, plus switches for side-to-side and up-and-down
 * oscillation, the room temperature the fan measures, a child lock and an off timer.
 *
 * It follows the air purifier card: the room on the left, the device on the right, the mode and the speed below.
 * The speed row shows only where the speed is yours to set (not in Auto or Turbo); without it the mode row slides
 * into its place. With several fans, a room switch in the title bar picks one; each room carries a dot while its fan runs,
 * and the power button sits at the end of the switch.
 */
export class FlatwhiteFanCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: FanCardConfig = { fans: [] };
  private fans: FanEntry[] = [];
  private data?: Hass;
  /**
   * What the last taps asked for, per fan, shown straight away until Home Assistant reports the same (or EXPECT_MS passes).
   * Without it a tap dimmed the whole card while the command ran and the chip changed only once the state came back.
   */
  private expected = new Map<string, { patch: Partial<Snapshot>; until: number }>();
  private expiry?: ReturnType<typeof setTimeout>;
  private error = '';
  private nodes: Record<string, HTMLElement> = {};
  private tabButtons: HTMLButtonElement[] = [];
  private modeButtons: HTMLButtonElement[] = [];
  private lockButton?: HTMLButtonElement;
  private speedButtons: HTMLButtonElement[] = [];
  private preferences: Record<string, string> = loadPrefs('flatwhite-fan');
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  private offsetInput?: HTMLInputElement;
  private lastSwitch = 0;
  /** Refreshes the countdown while one runs. */
  private tick?: ReturnType<typeof setInterval>;

  setConfig(config: FanCardConfig) {
    const fans = (config.fans || []).map(fanEntry);
    if (!fans.length || fans.some((f) => !f.fan?.startsWith('fan.'))) throw new Error('List the fans (fan.…) under fans:.');
    this.config = { ...config };
    this.fans = fans;
    this.ensureDOM();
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
  disconnectedCallback() {
    if (this.tick) clearInterval(this.tick);
    this.tick = undefined;
  }
  getCardSize() {
    return 7;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 };
  }

  /** The fan the card shows: the one picked last on this browser if it is still listed, else the first running one, else the first. */
  private get current(): FanEntry {
    const picked = this.fans.find((f) => f.fan === this.preferences.selected);
    return picked ?? this.fans.find((f) => this.entity(f.fan)?.state === 'on') ?? this.fans[0] ?? { fan: '' };
  }
  private entity(id?: string) {
    return id ? this.data?.states[id] : undefined;
  }
  private ids(f: FanEntry) {
    const slug = f.fan.replace(/^fan\./, '');
    return {
      temperature: f.temperature ?? `sensor.${slug}_temperature`,
      lock: f.lock ?? `switch.${slug}_child_lock`,
      horizontal: f.horizontal ?? `switch.${slug}_horizontal_oscillation`,
      vertical: f.vertical ?? `switch.${slug}_vertical_oscillation`,
      timer: f.timer ?? `number.${slug}_timer_off`,
    };
  }
  private get imageScale() {
    const v = Number(this.preferences.size);
    return Number.isFinite(v) && v > 0 ? Math.min(180, Math.max(50, v)) / 100 : 1;
  }
  private get offsetY() {
    const v = Number(this.preferences.offsetY);
    return Number.isFinite(v) ? Math.min(100, Math.max(-100, v)) : 0;
  }

  private snapshot(f: FanEntry): Snapshot {
    const real = this.reported(f);
    const wish = this.expected.get(f.fan);
    if (!wish) return real;
    if (Date.now() > wish.until) {
      this.expected.delete(f.fan);
      return real;
    }
    // A field Home Assistant now reports as asked is settled; the rest still shows what was asked for.
    for (const key of Object.keys(wish.patch) as (keyof Snapshot)[]) if (real[key] === wish.patch[key]) delete wish.patch[key];
    if (!Object.keys(wish.patch).length) {
      this.expected.delete(f.fan);
      return real;
    }
    return { ...real, ...wish.patch };
  }

  /** The fan as Home Assistant reports it. */
  private reported(f: FanEntry): Snapshot {
    const ids = this.ids(f);
    const fan = this.entity(f.fan);
    const online = connected(this.data) && valid(fan?.state);
    const step = Number(fan?.attributes.percentage_step);
    const speeds = Number.isFinite(step) && step > 0 ? Math.max(1, Math.round(100 / step)) : SPEEDS;
    const presets = fan?.attributes.preset_modes;
    const sensor = this.entity(ids.temperature);
    const own = num(sensor?.state);
    const temperature = Number.isFinite(own) ? own : Number(fan?.attributes.temperature ?? NaN);
    const h = this.entity(ids.horizontal);
    const v = this.entity(ids.vertical);
    const timer = this.entity(ids.timer);
    return {
      online,
      on: fan?.state === 'on',
      mode: String(fan?.attributes.preset_mode ?? ''),
      modes: Array.isArray(presets) && presets.length ? presets.map(String) : MODES,
      speed: speedOf(fan?.attributes.percentage, speeds),
      speeds,
      temperature,
      unit: String(sensor?.attributes.unit_of_measurement ?? this.data?.config?.unit_system?.temperature ?? '°C'),
      horizontal: h ? h.state === 'on' : fan?.attributes.oscillating === true,
      vertical: v?.state === 'on',
      canHorizontal: valid(h?.state) || typeof fan?.attributes.oscillating === 'boolean',
      canVertical: valid(v?.state),
      timer: num(timer?.state),
      canTimer: valid(timer?.state),
      autoOff: minutesLeft(this.entity(countdownId(f))),
      lock: this.entity(ids.lock)?.state === 'on',
      canLock: valid(this.entity(ids.lock)?.state),
    };
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + fanCss;
    this.root.append(style);
    const card = el('ha-card' as any, 'fan') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    this.nodes.maker = el('span', 'maker', 'Dreo');
    heading.append(this.nodes.title, this.nodes.maker);
    header.append(heading);
    // The room switch in the title bar: the appearance button (shown on hover), a room per fan (only with more than one),
    // then the power button.
    this.nodes.settings = button('Card appearance', 'mdi:dots-horizontal', () => this.openSettings(), 'segment settings');
    this.nodes.power = button('Turn the fan on', 'mdi:power', () => void this.power(), 'segment power');
    const tabs = el('div', 'segmented fan-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Room and power');
    this.nodes.tabs = tabs;
    header.append(tabs);
    card.append(header);

    // Body: the room on the left, the fan on the right
    const body = el('div', 'body');
    const read = el('div', 'read');
    this.nodes.status = el('div', 'status');
    this.nodes.status.setAttribute('role', 'status');
    this.nodes.detail = el('div', 'detail');
    const reading = el('div', 'reading');
    this.nodes.value = el('span', 'value', '—');
    this.nodes.unit = el('span', 'unit', '');
    reading.append(this.nodes.value, this.nodes.unit);
    this.nodes.caption = el('div', 'caption', 'Room temperature');
    // The speed bar: one pip per speed, lit up to the fan's own.
    this.nodes.pips = el('div', 'pips');
    this.nodes.pips.setAttribute('role', 'img');
    this.nodes.extras = el('div', 'extras');
    read.append(this.nodes.status, this.nodes.detail, reading, this.nodes.caption, this.nodes.pips, this.nodes.extras);

    this.nodes.photo = el('img', 'photo');
    const fallback = el('div', 'photo-fallback');
    fallback.append(icon('mdi:fan'));
    this.nodes.photoFallback = fallback;
    body.append(read, this.nodes.photo, fallback);
    card.append(body);

    // Controls: the mode, then the speed
    const controls = el('div', 'controls');
    const modeRow = el('div', 'control-row mode-row');
    modeRow.append(el('span', '', 'Mode'));
    const modes = el('div', 'segmented modes-group');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Fan mode');
    this.nodes.modes = modes;
    modeRow.append(modes);
    const speedRow = el('div', 'control-row speed-row');
    this.nodes.speedRow = speedRow;
    speedRow.append(el('span', '', 'Speed'));
    const speeds = el('div', 'segmented speeds');
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', 'Fan speed');
    this.nodes.speeds = speeds;
    speedRow.append(speeds);
    controls.append(modeRow, speedRow);
    card.append(controls);

    // Footer: the swings on the left, the off timer on the right
    const footer = el('footer');
    const swings = el('div', 'chips');
    this.nodes.swingH = this.chip('mdi:arrow-left-right', 'Swing', () => void this.toggleSwing('horizontal'));
    this.nodes.swingV = this.chip('mdi:arrow-up-down', 'Tilt', () => void this.toggleSwing('vertical'));
    swings.append(this.nodes.swingH, this.nodes.swingV);
    this.nodes.timer = this.chip('mdi:timer-outline', 'Timer', () => void this.cycleTimer());
    this.nodes.timer.classList.add('timer');
    footer.append(swings, this.nodes.timer);
    card.append(footer);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    card.append(this.nodes.error);

    this.root.append(this.appearanceSheet());
  }

  private chip(glyph: string, label: string, action: () => void) {
    const b = el('button', 'chip');
    b.type = 'button';
    b.append(icon(glyph), el('span', '', label));
    b.addEventListener('click', action);
    return b;
  }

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
        savePrefs('flatwhite-fan', this.preferences);
        syncRange(input);
        this.update();
      });
      field.append(input);
      sheet.append(field);
      return input;
    };
    this.sizeInput = range('Image size', '50', '180', (v) => (this.preferences.size = v));
    this.offsetInput = range('Vertical position', '-100', '100', (v) => (this.preferences.offsetY = v));
    sheet.append(el('p', 'sheet-note', 'Appearance is saved in this browser.'));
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

  /** Switches to this fan, if the card holds it (also used by the overview's capsules). */
  select(fan: string) {
    if (this.preferences.selected === fan || !this.fans.some((f) => f.fan === fan)) return;
    this.preferences.selected = fan;
    savePrefs('flatwhite-fan', this.preferences);
    this.error = '';
    this.update();
  }

  /** A tab's name: the room it is in, else the fan's own name. */
  private tabName(f: FanEntry) {
    return f.location || String(this.entity(f.fan)?.attributes.friendly_name ?? f.fan.replace(/^fan\./, '').replace(/_/g, ' '));
  }

  private update() {
    if (!this.nodes.card) return;
    const f = this.current;
    const s = this.snapshot(f);
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : this.data?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;
    const style = this.config.style === 'glass' ? 'glass' : 'signature';
    setAttr(this.nodes.card, 'class', `fan ${dark ? 'dark' : 'light'} ${style}`);
    setText(this.nodes.title, this.config.name || 'Fan');
    const maker = this.config.maker || 'Dreo';
    setText(this.nodes.maker, f.location && this.fans.length === 1 ? `${maker} · ${f.location}` : maker);

    // The room switch: one room per fan with a dot while it runs, and the power button at the end. A single fan gets power alone.
    const multi = this.fans.length > 1;
    setChildren(this.nodes.tabs, multi ? this.fans.map((x) => x.fan + '=' + this.tabName(x)).join() : 'single', () => {
      this.tabButtons = (multi ? this.fans : []).map((x) => {
        const b = el('button', 'segment tab');
        b.type = 'button';
        b.dataset.value = x.fan;
        const dot = el('span', 'run');
        dot.setAttribute('aria-hidden', 'true');
        b.append(dot, el('span', '', this.tabName(x)));
        b.addEventListener('click', () => this.select(x.fan));
        return b;
      });
      return [this.nodes.settings, ...this.tabButtons, this.nodes.power];
    });
    for (const b of this.tabButtons) {
      const selected = b.dataset.value === f.fan;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      setAttr(b, 'title', `Show the fan in ${this.tabName(this.fans.find((x) => x.fan === b.dataset.value)!)}`);
      b.classList.toggle('running', this.entity(b.dataset.value)?.state === 'on');
    }

    // Photo: the fan's own, the card's, a generic one, else a fan glyph that turns with the speed.
    const photo = this.nodes.photo as HTMLImageElement;
    const files = [f.photo, this.config.photo, 'dreo-air-circulator.webp', 'fan.webp'].filter((x): x is string => !!x);
    bindFirstPhoto(photo, files.map(photoUrl), this.nodes.photoFallback);
    setAttr(photo, 'alt', `Fan in ${f.location || 'this room'}`);
    const transform = `translateY(${this.offsetY}px) scale(${this.imageScale})`;
    setStyleProp(photo, 'transform-origin', 'center');
    setStyleProp(photo, 'transform', transform);
    setStyleProp(this.nodes.photoFallback, 'transform', transform);
    const spinning = s.on && s.online;
    this.nodes.photoFallback.classList.toggle('spinning', spinning);
    // Faster with each speed: about 2.4 s a turn at speed 1, 0.5 s at the top.
    const speed = Number.isFinite(s.speed) ? s.speed : Math.ceil(s.speeds / 2);
    setStyleProp(this.nodes.photoFallback, '--turn', `${turnSeconds(speed, s.speeds)}s`);

    const mode = MODE_LABELS[s.mode] ?? (s.mode ? s.mode.replace(/^./, (c) => c.toUpperCase()) : '');
    const swing = s.horizontal && s.vertical ? 'swinging all round' : s.horizontal ? 'swinging side to side' : s.vertical ? 'tilting up and down' : '';
    // Home Assistant is connected but cannot reach the fan: it is offline, not a connection problem.
    const offline = !s.online && connected(this.data);
    const status = !s.online
      ? offline ? 'Offline' : 'Unavailable'
      : !s.on
        ? 'Off'
        : s.mode === 'natural'
          ? 'Natural breeze'
          : s.mode === 'sleep'
            ? 'Sleep breeze'
            : s.mode === 'auto'
              ? 'Following the room'
              : s.mode === 'turbo'
                ? 'Turbo'
                : 'Steady breeze';
    const detail = !s.online
      ? offline ? 'Check its power and Wi-Fi connection' : 'Check the Home Assistant connection'
      : !s.on
        ? 'Standby'
        : [mode, Number.isFinite(s.speed) ? `speed ${s.speed} of ${s.speeds}` : '', swing].filter(Boolean).join(' · ');
    setText(this.nodes.status, status);
    setText(this.nodes.detail, detail);

    // The fan's own thermometer leads: the room is why the fan runs.
    const hasTemp = Number.isFinite(s.temperature);
    setText(this.nodes.value, hasTemp ? s.temperature.toFixed(1) : '—');
    setText(this.nodes.unit, hasTemp ? s.unit : '');
    setText(this.nodes.caption, f.location ? `Room temperature · ${f.location}` : 'Room temperature');

    setChildren(this.nodes.pips, String(s.speeds), () => Array.from({ length: s.speeds }, () => el('span', 'pip')));
    const lit = s.on && Number.isFinite(s.speed) ? s.speed : 0;
    for (const [i, pip] of [...this.nodes.pips.children].entries()) (pip as HTMLElement).classList.toggle('lit', i < lit);
    this.nodes.pips.classList.toggle('idle', !s.on);
    setAttr(this.nodes.pips, 'aria-label', !s.online ? (offline ? 'Fan offline' : 'Fan unavailable') : lit ? `Speed ${lit} of ${s.speeds}` : 'Fan off');

    // The automation's countdown first (it runs the fan for a set time), else the fan's own off timer.
    setText(this.nodes.extras, !s.on ? '' : s.autoOff !== undefined ? `Turns off in ${duration(s.autoOff)}` : s.timer > 0 ? `Turns off in ${duration(s.timer)}` : '');
    // A countdown has nothing in Home Assistant that changes each minute, so the card refreshes itself while one runs.
    const counting = s.on && s.autoOff !== undefined;
    if (counting && !this.tick) this.tick = setInterval(() => this.update(), 15_000);
    if (!counting && this.tick) {
      clearInterval(this.tick);
      this.tick = undefined;
    }

    // Only an offline fan disables the controls; a command on its way leaves the card as it is.
    const busy = !s.online;
    const power = this.nodes.power as HTMLButtonElement;
    power.disabled = busy;
    const powerLabel = s.on ? 'Turn the fan off' : 'Turn the fan on';
    setAttr(power, 'aria-label', powerLabel);
    setAttr(power, 'title', powerLabel);
    setAttr(power, 'aria-pressed', String(s.on));
    power.classList.toggle('on', s.on);

    // Modes the fan has, in the card's order; the lock sits at the end like on the purifier.
    const modes = MODES.filter((m) => s.modes.includes(m));
    setChildren(this.nodes.modes, modes.join(), () => {
      this.modeButtons = modes.map((m) => {
        const b = el('button', 'segment', MODE_LABELS[m]);
        b.type = 'button';
        b.dataset.value = m;
        b.setAttribute('aria-label', `${MODE_LABELS[m]} mode`);
        b.addEventListener('click', () => void this.setMode(m));
        return b;
      });
      const lock = el('button', 'segment lock') as HTMLButtonElement;
      lock.type = 'button';
      lock.addEventListener('click', () => void this.toggleLock());
      this.lockButton = lock;
      return [...this.modeButtons, lock];
    });
    for (const b of this.modeButtons) {
      const selected = s.on && b.dataset.value === s.mode;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.disabled = busy;
    }
    if (this.lockButton) {
      const lock = this.lockButton;
      setChildren(lock, String(s.lock), () => [icon(s.lock ? 'mdi:lock' : 'mdi:lock-open-variant-outline')]);
      lock.classList.toggle('selected', s.lock);
      setAttr(lock, 'aria-pressed', String(s.lock));
      setAttr(lock, 'aria-label', s.lock ? 'Unlock the fan buttons' : 'Lock the fan buttons');
      setAttr(lock, 'title', s.lock ? 'Fan buttons locked' : 'Fan buttons unlocked');
      lock.disabled = busy || !s.canLock;
      lock.hidden = !s.canLock;
    }

    const steps = Array.from({ length: s.speeds }, (_, i) => i + 1);
    setChildren(this.nodes.speeds, steps.join(), () => {
      this.speedButtons = steps.map((step) => {
        const b = el('button', 'segment', String(step));
        b.type = 'button';
        b.dataset.value = String(step);
        b.setAttribute('aria-label', `Speed ${step}`);
        b.addEventListener('click', () => void this.setSpeed(step));
        return b;
      });
      return this.speedButtons;
    });
    for (const b of this.speedButtons) {
      const selected = s.on && Number(b.dataset.value) === s.speed;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.disabled = busy;
    }
    // No speed to set (off, Auto or Turbo): the mode row slides down into the speed row's place (fan.css).
    const noSpeed = !s.on || SELF_SPEED.has(s.mode);
    setAttr(this.nodes.card, 'data-speed', noSpeed ? 'off' : 'on');
    if (this.nodes.speedRow.inert !== noSpeed) this.nodes.speedRow.inert = noSpeed;
    if (!this.nodes.card.hasAttribute('data-animated')) requestAnimationFrame(() => this.nodes.card.setAttribute('data-animated', ''));

    const chip = (node: HTMLElement, on: boolean, can: boolean, label: string) => {
      const b = node as HTMLButtonElement;
      b.hidden = !can;
      b.disabled = busy;
      b.classList.toggle('selected', on);
      setAttr(b, 'aria-pressed', String(on));
      setAttr(b, 'title', label);
    };
    chip(this.nodes.swingH, s.horizontal, s.canHorizontal, s.horizontal ? 'Stop swinging side to side' : 'Swing side to side');
    chip(this.nodes.swingV, s.vertical, s.canVertical, s.vertical ? 'Stop tilting up and down' : 'Tilt up and down');
    const timed = s.timer > 0;
    const next = nextTimer(s.timer);
    chip(this.nodes.timer, s.on && timed, s.canTimer, next ? `Turn off in ${duration(next)}` : 'Cancel the timer');
    (this.nodes.timer as HTMLButtonElement).disabled = busy || !s.on;
    setText(this.nodes.timer.lastElementChild!, s.on && timed ? duration(s.timer) : 'Timer');

    setText(this.nodes.error, this.error);
    this.nodes.error.hidden = !this.error;
  }

  private gate() {
    const now = Date.now();
    if (now - this.lastSwitch < SWITCH_DELAY_MS) return false;
    this.lastSwitch = now;
    return true;
  }

  /** Sends a command, showing `patch` on the card at once. If the command fails the card goes back to what HA reports. */
  private async perform(fan: string, patch: Partial<Snapshot>, action: () => Promise<unknown>) {
    const wish = this.expected.get(fan);
    this.expected.set(fan, { patch: { ...wish?.patch, ...patch }, until: Date.now() + EXPECT_MS });
    // Redraw once the wait is over, in case Home Assistant never reports the change.
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.update(), EXPECT_MS + 50);
    this.error = '';
    this.update();
    try {
      await action();
    } catch {
      this.expected.delete(fan);
      this.error = 'Couldn\'t update the fan. Try again.';
    } finally {
      this.update();
    }
  }

  private get ready() {
    return !!this.current.fan && connected(this.data) && this.gate();
  }

  private async power() {
    if (!this.ready) return;
    const id = this.current.fan;
    const on = this.snapshot(this.current).on;
    await this.perform(id, { on: !on }, () => this.data!.callService('fan', on ? 'turn_off' : 'turn_on', { entity_id: id }));
  }

  private async setMode(mode: string) {
    if (!this.ready) return;
    const id = this.current.fan;
    await this.perform(id, { on: true, mode }, async () => {
      if (this.entity(id)?.state !== 'on') await this.data!.callService('fan', 'turn_on', { entity_id: id });
      await this.data!.callService('fan', 'set_preset_mode', { entity_id: id, preset_mode: mode });
    });
  }

  private async setSpeed(step: number) {
    if (!this.ready) return;
    const f = this.current;
    const percentage = percentageOf(step, this.snapshot(f).speeds);
    await this.perform(f.fan, { on: true, speed: step }, () =>
      this.entity(f.fan)?.state === 'on'
        ? this.data!.callService('fan', 'set_percentage', { entity_id: f.fan, percentage })
        : this.data!.callService('fan', 'turn_on', { entity_id: f.fan, percentage }),
    );
  }

  /** Side to side uses its switch, or the fan's own oscillate when there is none; up and down has only its switch. */
  private async toggleSwing(axis: 'horizontal' | 'vertical') {
    if (!this.ready) return;
    const f = this.current;
    const id = this.ids(f)[axis];
    const s = this.snapshot(f);
    const on = axis === 'horizontal' ? s.horizontal : s.vertical;
    if (this.entity(id)) await this.perform(f.fan, { [axis]: !on }, () => this.data!.callService('switch', on ? 'turn_off' : 'turn_on', { entity_id: id }));
    else if (axis === 'horizontal') await this.perform(f.fan, { horizontal: !on }, () => this.data!.callService('fan', 'oscillate', { entity_id: f.fan, oscillating: !on }));
  }

  /** Off timer: each tap sets the next step (30 min, 1, 2, 4, 8 h), and the one after 8 h cancels it. */
  private async cycleTimer() {
    if (!this.ready) return;
    const f = this.current;
    const id = this.ids(f).timer;
    if (!this.entity(id) || this.entity(f.fan)?.state !== 'on') return;
    const value = nextTimer(this.snapshot(f).timer);
    await this.perform(f.fan, { timer: value }, () => this.data!.callService('number', 'set_value', { entity_id: id, value }));
  }

  private async toggleLock() {
    if (!this.ready) return;
    const f = this.current;
    const id = this.ids(f).lock;
    if (!this.entity(id)) return;
    const on = this.snapshot(f).lock;
    await this.perform(f.fan, { lock: !on }, () => this.data!.callService('switch', on ? 'turn_off' : 'turn_on', { entity_id: id }));
  }
}

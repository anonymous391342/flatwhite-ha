import { photo as photoUrl, bindPhoto } from './photos';
import { el, button, connected, loadPrefs, savePrefs, type Hass } from './types';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import humidity from './humidity.css' with { type: 'text' };

/** Set under `humidity:` in the home card (or passed directly when used on its own). */
export interface HumidityConfig {
  /** Room humidity sensor, e.g. sensor.meter_pro_co2_a0_humidity */
  sensor: string;
  /** Every humidifier in this room, e.g. humidifier.living_room_humidifier_r */
  humidifiers: string[];
  /** Optional sensor holding the target humidity. Without it, the target is worked out from `outdoor`. */
  target?: string;
  /** Outdoor weather entity, e.g. weather.terrace_oldenburg. Used for the target when `target` is not set. */
  outdoor?: string;
  /** Photo file name in the photos folder. Defaults to humidifier.webp. */
  photo?: string;
  /** Heading shown on the card. Defaults to "Humidity". */
  name?: string;
  style?: 'signature' | 'glass';
}

const SPEED_LABELS: Record<string, string> = { off: 'Off', sleep: 'Sleep', medium: 'Medium', high: 'High' };
const SPEED_RANK: Record<string, number> = { sleep: 1, medium: 2, high: 3 };
const HISTORY_MINUTES = 30;
const HISTORY_REFRESH_MS = 60_000;
const TICK_MS = 30_000;

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
const num = (s?: string) => (valid(s) ? Number(s) : NaN);
/** Water tank sensors (device class moisture): "on" = water present, "off" = empty. */
const isEmpty = (s?: string) => s === 'off' || s?.toLowerCase() === 'empty';
/** humidifier.living_room_humidifier_r → binary_sensor.living_room_humidifier_r_water_tank */
const waterSensor = (id: string) => id.replace(/^humidifier\./, 'binary_sensor.') + '_water_tank';

/** Mirrors the target table in the "Anti-Condensation & Quiet Control" automation. */
export function targetFor(outdoorC: number): number {
  const t = Number.isFinite(outdoorC) ? outdoorC : 5; // the automation falls back to 5 °C
  return t < -5 ? 46 : t < -3 ? 47 : t < -2 ? 48 : 50;
}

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

export class FlatwhiteHumidityCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: HumidityConfig = { sensor: '', humidifiers: [] };
  private data?: Hass;
  private pending = false;
  private error = '';
  private timer?: ReturnType<typeof setInterval>;
  private nodes: Record<string, HTMLElement> = {};
  private speeds: HTMLButtonElement[] = [];
  private history: { t: number; v: number }[] = [];
  private historyAt = 0;
  private historyBusy = false;
  private preferences: Record<string, string> = {};
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  private offsetInput?: HTMLInputElement;

  setConfig(config: HumidityConfig) {
    if (!config.sensor?.startsWith('sensor.')) throw new Error('Set the room humidity sensor (sensor.…).');
    if (!Array.isArray(config.humidifiers) || !config.humidifiers.length || config.humidifiers.some((id) => !id.startsWith('humidifier.')))
      throw new Error("List the room's humidifiers (humidifier.…).");
    const changed = this.config.sensor !== config.sensor || this.config.humidifiers.join() !== config.humidifiers.join();
    this.config = { ...config };
    this.preferences = loadPrefs('flatwhite-humidity:' + config.sensor);
    if (changed) {
      this.history = [];
      this.historyAt = 0;
    }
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
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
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
  /** Target humidity in %, or NaN when it cannot be worked out. */
  private get target(): number {
    if (this.config.target) return num(this.entity(this.config.target)?.state);
    if (!this.config.outdoor) return NaN;
    return targetFor(Number(this.entity(this.config.outdoor)?.attributes.temperature));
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
    style.textContent = css + glass + humidity;
    this.root.append(style);
    const card = el('ha-card' as any, 'humidity') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    // Header
    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    heading.append(this.nodes.title, el('span', 'maker', 'Philips'));
    header.append(heading);
    this.nodes.power = button('Turn humidifiers on', 'mdi:power', () => void this.power(), 'icon-button power');
    header.append(button('Card appearance', 'mdi:dots-horizontal', () => this.openSettings(), 'icon-button settings'), this.nodes.power);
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
    segmented.replaceChildren(...this.speeds);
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
      savePrefs('flatwhite-humidity:' + this.config.sensor, this.preferences);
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
      savePrefs('flatwhite-humidity:' + this.config.sensor, this.preferences);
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
    const online = connected(h) && valid(roomState);
    const current = num(roomState);
    const target = this.target;
    const on = this.running.length > 0;
    const speed = this.speed;
    const low = this.waterLow;
    const now = Date.now();
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : h?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;

    this.nodes.card.className = `humidity ${dark ? 'dark' : 'light'} ${this.cardStyle === 'glass' ? 'glass' : 'signature'}`;
    this.nodes.title.textContent = this.config.name || 'Humidity';

    const photo = this.nodes.photo as HTMLImageElement;
    bindPhoto(photo, photoUrl(this.config.photo || 'humidifier.webp'));
    photo.alt = `Humidifier in ${this.config.name || 'this room'}`;
    photo.style.transformOrigin = 'center';
    photo.style.transform = `translateY(${this.offsetY}px) scale(${this.imageScale})`;

    // Countdown: only while running, only when more than 2 points short of the target.
    const gap = target - current;
    const wantsTrend = online && on && Number.isFinite(gap) && gap > 2;
    if (wantsTrend) this.refreshHistory();
    const eta = wantsTrend ? minutesToTarget(this.history, now, current, target) : undefined;

    const status = !online
      ? 'Unavailable'
      : low.length
        ? 'Refill water'
        : !on
          ? gap < 0
            ? 'Standby'
            : 'Off'
          : gap < 0
            ? 'Above target'
            : gap === 0
              ? 'At target'
            : gap <= 2
              ? 'Almost there'
              : 'Humidifying';
    let detail = '';
    if (!online) detail = 'Check the Home Assistant connection';
    else if (low.length) detail = 'Fill the water tank to continue';
    else if (eta !== undefined) detail = `About ${Math.max(1, Math.round(eta))} min to ${target}%`;
    this.nodes.status.textContent = status;
    this.nodes.detail.textContent = detail;

    this.nodes.value.textContent = Number.isFinite(current) ? String(current) : '—';
    this.nodes.unit.textContent = Number.isFinite(current) ? '%' : '';
    this.nodes.caption.textContent = Number.isFinite(target) ? `Target humidity ${target}%` : 'Target humidity unknown';

    // Above target the humidifiers are meant to stay off, so the speed buttons are locked.
    const aboveTarget = gap < 0;
    const busy = !online || this.pending;
    const power = this.nodes.power as HTMLButtonElement;
    power.disabled = busy || !this.config.humidifiers.length;
    power.setAttribute('aria-label', on ? 'Turn humidifiers off' : 'Turn humidifiers on');
    power.title = on ? 'Turn humidifiers off' : 'Turn humidifiers on';
    power.setAttribute('aria-pressed', String(on));
    power.classList.toggle('on', on);

    for (const b of this.speeds) {
      const selected = b.dataset.value === speed;
      b.classList.toggle('selected', selected);
      b.setAttribute('aria-pressed', String(selected));
      b.disabled = busy || aboveTarget;
    }

    const waterState = !this.waterKnown ? 'Unavailable' : low.length ? 'Refill needed' : 'OK';
    this.mark('water', low.length ? 'refill' : this.waterKnown ? 'ready' : 'inactive', `Water: ${waterState}`);

    this.nodes.error.textContent = this.error;
    this.nodes.error.hidden = !this.error;

    // Re-render every 30 s while running so the countdown stays current.
    if (online && on && this.isConnected) {
      if (!this.timer) this.timer = setInterval(() => this.update(), TICK_MS);
    } else if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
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
      this.error = 'Could not update the humidifiers. Try again.';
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

  private async setSpeed(value: string) {
    if (!connected(this.data)) return;
    if (num(this.entity(this.config.sensor)?.state) > this.target) return; // above target: speed is locked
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

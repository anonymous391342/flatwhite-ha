import { el, icon, button, connected, emitError, type Hass, type Entity } from './types';
import css from './eink.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Card for the BLOOMIN8 E-Ink Canvas: the photo on screen, battery, next photo,
 * and a settings sheet for sleep and wake behaviour, clearing the screen and restarting.
 */
export interface EinkConfig {
  type?: string;
  /** The part the canvas's entity names share, e.g. "living_room_living_room". */
  prefix: string;
  /** Name shown on the card. */
  name?: string;
}

/** Battery dot: red below 20%, yellow up to 40%, green above that. */
export function batteryLevel(value: number) {
  if (!Number.isFinite(value)) return 'unknown';
  if (value < 20) return 'red';
  if (value <= 40) return 'yellow';
  return 'green';
}

const SETTINGS: [string, string][] = [
  ['sleep_duration', 'Sleep duration'],
  ['max_idle_time', 'Max idle time'],
  ['wake_sensitivity', 'Wake sensitivity'],
];
const CONFIRM_MS = 4000;
/** supported_features bit for next track. */
const NEXT_TRACK = 32;

function ago(date: Date) {
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function capitalise(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function numberOf(state?: string) {
  if (state === undefined || state === 'unknown' || state === 'unavailable' || state === '') return NaN;
  return Number(state);
}

export class FlatwhiteEinkCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: EinkConfig = { prefix: '' };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private selects: { suffix: string; select: HTMLSelectElement }[] = [];
  private sheet?: HTMLDialogElement;
  private busy = false;
  private armed = '';
  private armTimer?: ReturnType<typeof setTimeout>;
  private advance?: { from: string; timer: ReturnType<typeof setTimeout> };

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: EinkConfig) {
    if (!config.prefix) throw new Error('Set the canvas prefix, e.g. "living_room_living_room".');
    this.config = { ...config };
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  disconnectedCallback() { if (this.armTimer) clearTimeout(this.armTimer); if (this.advance) clearTimeout(this.advance.timer); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, rows: 6, min_columns: 6, min_rows: 4 }; }

  private entityId(domain: string, suffix = '') {
    return `${domain}.${this.config.prefix}${suffix ? '_' + suffix : ''}`;
  }
  private e(domain: string, suffix = ''): Entity | undefined {
    return this.data?.states[this.entityId(domain, suffix)];
  }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
    const host = this.nodes.sheetHost;
    host?.classList.toggle('dark', dark);
    host?.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.prefix) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'eink light');
    this.nodes.card = card;

    // The canvas in a frame, shaped like the real 3:4 screen.
    // The stage takes the space the grid gives it and sizes the frame inside it, so the frame never adds height to the card.
    const stage = el('div', 'stage');
    const frame = el('div', 'frame');
    const shot = el('img', 'shot');
    shot.alt = '';
    const fallback = el('span', 'shot-fallback');
    fallback.append(icon('mdi:image-frame'));
    frame.append(shot, fallback);
    stage.append(frame);
    this.nodes.shot = shot;
    this.nodes.fallback = fallback;

    // Name, status and the next photo.
    const info = el('div', 'info');
    const top = el('div', 'info-top');
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.status = el('p', 'status');
    this.nodes.detail = el('p', 'detail');
    titles.append(this.nodes.name, this.nodes.status, this.nodes.detail);
    top.append(titles);
    this.nodes.next = el('button', 'next-button');
    (this.nodes.next as HTMLButtonElement).type = 'button';
    this.nodes.next.append(icon('mdi:skip-next'), el('span', '', 'Next photo'));
    this.nodes.next.addEventListener('click', () => void this.nextPhoto());
    // The wrapper animates in and out, so the photo gives up or gets back the space as the button appears.
    const nextWrap = el('div', 'next-wrap');
    nextWrap.append(this.nodes.next);
    this.nodes.nextWrap = nextWrap;
    info.append(top, nextWrap);

    // Battery: one dot and a label.
    const battery = el('footer', 'battery');
    battery.setAttribute('aria-label', 'Battery');
    this.nodes.battery = battery;
    this.nodes.dot = el('span', 'dot');
    this.nodes.dot.setAttribute('aria-hidden', 'true');
    const indicator = el('span', 'indicator');
    this.nodes.batteryLabel = el('span', '', 'Battery');
    indicator.append(this.nodes.dot, this.nodes.batteryLabel);
    battery.append(indicator);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    // Settings sheet: the three sleep and wake choices, then clear screen and restart.
    const sheet = el('dialog') as HTMLDialogElement;
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Canvas settings');
    const sheetHeader = el('div', 'sheet-header');
    sheetHeader.append(el('h3', '', 'Canvas settings'), button('Close settings', 'mdi:close', () => sheet.close()));
    sheet.append(sheetHeader);
    for (const [suffix, label] of SETTINGS) {
      const wrap = el('label');
      wrap.append(el('span', '', label));
      const select = el('select') as HTMLSelectElement;
      select.setAttribute('aria-label', label);
      select.addEventListener('change', () => void this.call('select', 'select_option', this.entityId('select', suffix), { option: select.value }));
      this.selects.push({ suffix, select });
      wrap.append(select);
      sheet.append(wrap);
    }
    const actions = el('div', 'sheet-actions');
    this.nodes.clear = el('button', 'secondary');
    (this.nodes.clear as HTMLButtonElement).type = 'button';
    this.nodes.clear.addEventListener('click', () => this.confirm('clear', () => void this.call('button', 'press', this.entityId('button', 'clear_screen'))));
    this.nodes.restart = el('button', 'secondary');
    (this.nodes.restart as HTMLButtonElement).type = 'button';
    this.nodes.restart.addEventListener('click', () => this.confirm('restart', () => void this.call('button', 'press', this.entityId('button', 'reboot'))));
    actions.append(this.nodes.clear, this.nodes.restart);
    sheet.append(actions, el('p', 'sheet-note', 'Clearing the screen removes the photo it\'s showing.'));
    sheet.addEventListener('click', (event) => {
      const r = sheet.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) sheet.close();
    });

    // The sheet sits beside the card, not inside it (as on the coffee card), so the card's
    // backdrop-filter doesn't wrap it. The wrapper carries the theme class for the sheet.
    card.append(stage, info, battery, this.nodes.error);
    const sheetHost = el('div', 'sheet-host');
    this.nodes.sheetHost = sheetHost;
    sheetHost.append(sheet);
    this.root.replaceChildren(style, card, sheetHost);
    this.applyAppearance();
  }

  private async call(domain: string, service: string, entityId: string, data: Record<string, unknown> = {}): Promise<boolean> {
    if (this.busy || !this.data) return false;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService(domain, service, { entity_id: entityId, ...data });
      return true;
    } catch (err) {
      const message = `The canvas didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
      return false;
    } finally {
      this.busy = false;
      this.update();
    }
  }

  /** The first tap arms the button for a few seconds; the second tap runs the action. */
  private confirm(key: string, action: () => void) {
    if (this.armed === key) {
      this.armed = '';
      if (this.armTimer) clearTimeout(this.armTimer);
      action();
      return;
    }
    this.armed = key;
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armTimer = setTimeout(() => { this.armed = ''; this.update(); }, CONFIRM_MS);
    this.update();
  }

  /** Next photo: the button stays off until the canvas reports a new image, or 20 seconds have passed. */
  private async nextPhoto() {
    if (this.advance) return;
    const from = this.imageStamp();
    if (!(await this.call('media_player', 'media_next_track', this.entityId('media_player')))) return;
    this.advance = {
      from,
      timer: setTimeout(() => {
        this.advance = undefined;
        this.update();
      }, 20000),
    };
    this.update();
  }

  /** When the canvas last changed its image (the bloomin8_last_image_advance helper). */
  private imageStamp() {
    return this.data?.states['input_datetime.bloomin8_last_image_advance']?.state ?? '';
  }

  private setError(message: string) {
    this.nodes.error.textContent = message;
    this.nodes.error.hidden = !message;
  }

  private update() {
    this.applyAppearance(); // re-check the theme on every update, as the other cards do
    if (!this.nodes.card || !this.data) return;
    const n = this.nodes;
    if (this.advance && this.imageStamp() !== this.advance.from) {
      clearTimeout(this.advance.timer);
      this.advance = undefined;
    }
    const live = connected(this.data);
    const media = this.e('media_player');
    const state = media?.state;
    const available = live && !!state && state !== 'unknown' && state !== 'unavailable';
    const asleep = state === 'off' || state === 'standby';

    const updated = this.e('sensor', 'last_update')?.state;
    const updatedDate = updated ? new Date(updated) : undefined;
    const updatedText = updatedDate && !Number.isNaN(updatedDate.getTime()) ? `Updated ${ago(updatedDate)}` : '';
    const playlist = media?.attributes.media_playlist as string | undefined;

    n.name.textContent = this.config.name || 'E-ink canvas';
    n.status.textContent = !live ? 'Home Assistant is disconnected'
      : !available ? 'Unavailable'
      : asleep ? 'Sleeping'
      : 'Showing a photo';
    n.detail.textContent = [playlist ? `From ${playlist}` : '', available ? updatedText : ''].filter(Boolean).join(' · ');
    n.detail.hidden = !n.detail.textContent;

    const picture = available ? (media?.attributes.entity_picture as string | undefined) : undefined;
    const shot = n.shot as HTMLImageElement;
    shot.hidden = !picture;
    if (picture && shot.getAttribute('src') !== picture) shot.src = picture;
    n.fallback.hidden = !!picture;

    const features = Number(media?.attributes.supported_features || 0);
    // Next photo shows only while the canvas is awake and showing a photo, and hides while it changes to the next one.
    const showNext = !!(features & NEXT_TRACK) && available && !asleep && !this.advance;
    n.card.classList.toggle('has-next', showNext);
    (n.next as HTMLButtonElement).disabled = !available || this.busy;

    // The battery shows only when it is low (below 20%). Otherwise the card gives the space to the photo.
    const battery = numberOf(this.e('sensor', 'battery')?.state);
    const low = Number.isFinite(battery) && battery < 20;
    n.battery.hidden = !low;
    n.card.classList.toggle('has-battery', low);
    n.dot.dataset.level = batteryLevel(battery);
    n.batteryLabel.title = Number.isFinite(battery) ? `Battery ${Math.round(battery)}%` : '';

    for (const { suffix, select } of this.selects) {
      const entity = this.e('select', suffix);
      const options = (entity?.attributes.options as string[] | undefined) ?? [];
      const signature = options.join('|');
      if (select.dataset.signature !== signature) {
        select.dataset.signature = signature;
        select.replaceChildren(...options.map((option) => {
          const item = el('option', '', capitalise(option));
          item.value = option;
          return item;
        }));
      }
      select.value = entity?.state ?? '';
      select.disabled = !live || this.busy || !entity || !options.length;
    }

    // A new ha-icon has to resolve its icon again, so the two buttons are only rebuilt when they change.
    const clearing = this.armed === 'clear';
    if (n.clear.dataset.armed !== String(clearing)) {
      n.clear.dataset.armed = String(clearing);
      n.clear.replaceChildren(icon(clearing ? 'mdi:check' : 'mdi:broom'), el('span', '', clearing ? 'Tap again to clear' : 'Clear screen'));
    }
    n.clear.classList.toggle('confirm', clearing);
    (n.clear as HTMLButtonElement).disabled = !available || this.busy;

    const restarting = this.armed === 'restart';
    if (n.restart.dataset.armed !== String(restarting)) {
      n.restart.dataset.armed = String(restarting);
      n.restart.replaceChildren(icon(restarting ? 'mdi:check' : 'mdi:restart'), el('span', '', restarting ? 'Tap again to restart' : 'Restart canvas'));
    }
    n.restart.classList.toggle('confirm', restarting);
    (n.restart as HTMLButtonElement).disabled = !live || this.busy;
  }
}

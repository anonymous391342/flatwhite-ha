import { el, icon, setAttr, setStyleProp, setText, moreInfo, readable, loadPrefs, savePrefs, type Entity, type Hass } from './types';
import { num, clamp, parseDate, titleCase } from './miele';
import { photo as photoUrl, bindPhoto } from './photos';
import css from './pet.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };

/**
 * Pet card for a Tractive GPS tracker: a round photo, battery and activity on the bottom line,
 * sleep, rest, weight and health, and a map view of where the tracker is.
 * One card per pet. Used inside the Flatwhite home card (`pets:`) or on its own.
 */
export interface PetConfig {
  type?: string;
  /** Tractive entity prefix, e.g. "living_room_joey" for device_tracker.living_room_joey and sensor.living_room_joey_battery. */
  prefix: string;
  /** Shown as the name. Defaults to the tracker's name in Home Assistant. */
  name?: string;
  /** Photo file in the flatwhite-home photos folder. Defaults to pet-<name>.webp, e.g. pet-joey.webp. */
  photo?: string;
  /** Location chip, from Bermuda: the room sensor, e.g. sensor.zofabxyu_area. Optional. */
  area?: string;
  /** Location chip: the terrace binary sensor. When on, the chip reads "Terrace". Optional. */
  terrace?: string;
  /** Location chip: the away binary sensor. When on, the chip reads "Outside". Optional. */
  away?: string;
}

/** Zoom level for the map: two steps closer than a street block, so the house, garden and street are readable. The zoom buttons move between the min and max. */
const MAP_ZOOM_DEFAULT = 18;
const MAP_ZOOM_MIN = 14;
const MAP_ZOOM_MAX = 19;
/** Size of one OpenStreetMap tile in pixels. Tiles are drawn at this size, never scaled. */
const TILE = 256;
/** Photo zoom in percent: 100 fills the circle, larger zooms in on the face. */
const PHOTO_ZOOM_MIN = 100;
const PHOTO_ZOOM_MAX = 250;
/** How long a new location reading must hold before the location chip shows it. */
const CHIP_HOLD_MS = 0;
/** How long the room must stay unknown before the dots show. A short dropout of one sensor keeps the last room without dots. */
const DOTS_DELAY_MS = 10000;
/** Zoom for a photo that has not been framed yet: 20 % in, so the slider is not empty. */
const PHOTO_ZOOM_DEFAULT = 120;

type TrackedEntity = Entity & { last_reported?: string; last_updated?: string };

/** One GPS fix on the track, with its time in milliseconds. */
interface TrackPoint { lat: number; lon: number; t: number }
/** Most points kept for the track, and how far back to load it from history when live tracking turns on. */
const TRACK_MAX = 400;
const TRACK_WINDOW_MS = 2 * 60 * 60 * 1000;
/** The History button offers these windows, in hours; every reported fix in the window is drawn in time order. */
const HISTORY_RANGES = [2, 8, 24];
const TRACK_HISTORY_MAX = 5000;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Sorts fixes by time, so the line connects each fix to the one reported next. */
function sortFixes(points: TrackPoint[]) {
  return [...points].sort((a, b) => a.t - b.t);
}

/** Sorts fixes by time and drops repeats of the same spot, so the live line only bends where the tracker moved. Keeps the newest `max`. */
function mergeTrack(points: TrackPoint[], max = TRACK_MAX) {
  const out: TrackPoint[] = [];
  for (const pt of sortFixes(points)) {
    const last = out[out.length - 1];
    if (last && last.lat === pt.lat && last.lon === pt.lon) continue;
    out.push(pt);
  }
  return out.slice(-max);
}

/** Elapsed time as "42 min" under an hour, then "8 h" from an hour on. */
function clock(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}

/** Minutes as "54 min", "4 h 59 min" or "2 h". */
export function duration(minutes: number) {
  if (!Number.isFinite(minutes)) return '—';
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** A status sensor's option, e.g. "normal" → "Normal", "elevated" → "Elevated". Unknown and unavailable read as unavailable. */
function status(state: string | undefined) {
  return !state || state === 'unknown' || state === 'unavailable' ? 'Unavailable' : readable(state);
}

/** The OpenStreetMap tile a coordinate falls in, with the fractional position inside it (in tiles). */
function tileOf(lat: number, lon: number, zoom: number) {
  const n = 2 ** zoom;
  const x = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y };
}

/** Metres one screen pixel covers at a latitude and zoom, for 256 px tiles. */
function metresPerPixel(lat: number, zoom: number) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

const METRICS = [
  ['night', 'Night sleep', 'mdi:weather-night'],
  ['day', 'Day sleep', 'mdi:sleep'],
  ['activity', 'Activity', 'mdi:cat'],
  ['weight', 'Weight', 'mdi:scale-bathroom'],
  ['heart', 'Heart rate', 'mdi:heart-pulse'],
  ['breath', 'Breathing', 'mdi:lungs'],
] as const;

const unit = (v: number) => Math.min(1, Math.max(0, v));

export class FlatwhitePetCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: PetConfig = { prefix: '' };
  private data?: Hass;
  /** This card's saved choices in this browser: photo framing (fx, fy, zoom). */
  private prefs: Record<string, string> = {};
  private nodes: Record<string, HTMLElement> = {};
  private timer?: ReturnType<typeof setInterval>;
  /** Ticks once a second so the map title's elapsed time counts up. */
  private clockTimer?: ReturnType<typeof setInterval>;
  /** Whether the tracker is in power saving (its live tracking switch is unavailable), and when it last reported, for the map title. */
  private inPowerSaving = false;
  /** When the tracker went into power saving: the live tracking switch became unavailable then. */
  private powerSavingSince?: Date;
  private lastReported?: Date;
  /** Map view on (replaces the photo) or off. */
  private showMap = false;
  /** Whether the tracker was roaming (live tracking on or off) at the last update, to notice the change into roaming. */
  private wasRoaming?: boolean;
  /** Whether the tracker was at home at the last update, to notice the change into home. */
  /** Framing the photo: drag to move it, the zoom slider sizes it. */
  private framing = false;
  /** The pending frame that measures the zoom slider's height. */
  private sliderFrame = 0;
  /** 0 = crop closed, 1 = open. The slider and tiles follow this value, animated by the script. */
  private openAmount = 0;
  private openFrame?: number;
  /** The chip's latest raw reading, the reading it is showing, and when the raw reading last changed. */
  /** The last room the sensors settled on, kept on the chip while they are locating. */
  private lastRoomName?: string;
  /** True from Outside until a terrace or room reading locks in: the locating chip reads "Nearby" meanwhile. */
  private nearby = false;
  private chipRaw?: { chip?: string; where: string };
  private chipShown?: { chip?: string; where: string };
  private chipKey = '';
  private chipSince = 0;
  private chipRenderedKey = '';
  private drag?: { x: number; y: number; fx: number; fy: number };
  private tileImgs: HTMLImageElement[] = [];
  private tileKey = '';
  /** Where the tracker has been while live tracking is on, drawn as a line on the map. */
  private track: TrackPoint[] = [];
  private trackLine?: SVGPolylineElement;
  private trackLoaded = false;
  private trackLoading = false;
  private trackPoints = '';
  /** Map zoom for this card, changed by the zoom buttons and remembered in this browser. */
  private mapZoom = MAP_ZOOM_DEFAULT;
  /** The History button: the chosen window of the track (2, 8 or 24 hours), drawn instead of the live track. */
  private historyOn = false;
  /** The chosen History window in hours, remembered while the card is open. */
  private historyHours = 2;
  private history: TrackPoint[] = [];
  private historyLoaded = false;
  private historyLoading = false;
  /** A dot at every fix on the line, so each reported position is visible as well as the connection to the next one. */
  private dotPath?: SVGPathElement;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.update(); }

  setConfig(config: PetConfig) {
    if (!config.prefix) throw new Error('Set the Tractive entity prefix, e.g. "living_room_joey".');
    this.config = { ...config };
    this.prefs = loadPrefs(this.key);
    const savedZoom = Number(this.prefs.mapZoom);
    this.mapZoom = Number.isFinite(savedZoom) ? Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, Math.round(savedZoom))) : MAP_ZOOM_DEFAULT;
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); this.startTimer(); this.startClock(); }
  disconnectedCallback() {
    if (this.timer) clearInterval(this.timer);
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.timer = undefined;
    this.clockTimer = undefined;
  }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 6, rows: 7, min_columns: 4, min_rows: 6 }; }

  /** The day's numbers and the battery move on by themselves, so refresh once a minute while the card is showing. */
  private startTimer() { if (!this.timer) this.timer = setInterval(() => this.update(), 60000); }
  private startClock() { if (!this.clockTimer) this.clockTimer = setInterval(() => { this.updateTitle(); this.renderChip(); }, 1000); }

  /** The location reading straight from the sensors: terrace, outside (away), the room, or locating. */
  private locationChip(h: Hass): { chip?: string; where: string } {
    if (!(this.config.area || this.config.terrace || this.config.away)) return { chip: undefined, where: 'room' };
    const onTerrace = !!this.config.terrace && h.states[this.config.terrace]?.state === 'on';
    const isAway = !!this.config.away && h.states[this.config.away]?.state === 'on';
    const room = this.config.area ? h.states[this.config.area]?.state : undefined;
    if (onTerrace) { this.nearby = false; return { chip: 'Terrace', where: 'terrace' }; }
    if (isAway) { this.nearby = true; return { chip: 'Outside', where: 'away' }; }
    // The room sensors report "Position unknown" as their state, so that counts as locating too.
    // While locating, the last known room stays on the chip, with the dots, rather than "Finding position".
    const locating = !room || room === 'unknown' || room === 'unavailable' || room === 'Position unknown';
    if (locating) return { chip: this.nearby ? 'Nearby' : (this.lastRoomName ?? 'Finding position'), where: 'locating' };
    this.nearby = false;
    this.lastRoomName = room;
    return { chip: room, where: 'room' };
  }

  /**
   * Shows the last settled location. A new reading replaces it only after it has held for two
   * minutes, so a flapping Bluetooth sensor leaves the chip on its previous value. Moving onto or
   * off the terrace shows at once: the terrace sensor already waits before it turns on.
   */
  private renderChip() {
    const raw = this.chipRaw;
    if (!raw || !this.nodes.chip) return;
    const key = `${raw.where}|${raw.chip ?? ''}`;
    const now = Date.now();
    if (key !== this.chipKey) {
      this.chipKey = key;
      this.chipSince = now;
    }
    const shownKey = this.chipShown ? `${this.chipShown.where}|${this.chipShown.chip ?? ''}` : '';
    const hold = raw.where === 'terrace' || this.chipShown?.where === 'terrace' ? 0 : CHIP_HOLD_MS;
    if (!this.chipShown || (key !== shownKey && now - this.chipSince >= hold)) this.chipShown = raw;
    const shown = this.chipShown;
    const finalKey = `${shown.where}|${shown.chip ?? ''}`;
    // The dots show only once the room has been unknown for DOTS_DELAY_MS. Checked every tick, so they appear on time.
    this.nodes.chipDots.hidden = !(shown.where === 'locating' && now - this.chipSince >= DOTS_DELAY_MS);
    if (finalKey === this.chipRenderedKey) return;
    this.chipRenderedKey = finalKey;
    setText(this.nodes.chipText, shown.chip ?? '');
    this.nodes.chip.hidden = !shown.chip;
    this.nodes.chip.dataset.where = shown.where;
    this.updateTitle();
  }

  /**
   * The status chip beside "Outside" (it used to sit over the map). Outside means the tracker's Bluetooth is gone; the
   * map only opens by itself while live tracking is available, so when the pet is Outside but in Tractive's Power Saving
   * Zone (live tracking off, so the card stays on the photo) the chip says so. Otherwise it says how long ago the tracker
   * last reported. Indoors and on the terrace there is no status chip: the tracker is nearly always in the zone there.
   */
  private updateTitle() {
    const chip = this.nodes.seen;
    if (!chip) return;
    const outside = this.chipShown?.where === 'away' && !!this.chipShown.chip;
    const text = !outside
      ? ''
      : this.inPowerSaving
        ? 'Power saving zone'
        : this.lastReported
          ? `Last position · ${Date.now() - this.lastReported.getTime() < 60_000 ? 'Now' : `${clock(Date.now() - this.lastReported.getTime())} ago`}`
          : '';
    if (text) setText(chip, text);
    if (chip.hidden !== !text) chip.hidden = !text;
  }
  /** Animates the crop amount to 0 or 1 over half a second, so the slider and tiles move together. */
  private animateOpen(target: number) {
    if (this.openFrame) cancelAnimationFrame(this.openFrame);
    const from = this.openAmount;
    const start = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 450);
      const eased = 1 - (1 - k) ** 3;
      this.openAmount = from + (target - from) * eased;
      // Set on the photo view only, so each frame restyles less of the card.
      this.nodes.photoGroup?.style.setProperty('--open', String(this.openAmount));
      // Fully closed: hide the slider outright, so no sliver of its edge is left from rounding.
      if (this.nodes.framing) this.nodes.framing.style.visibility = this.openAmount <= 0.001 ? 'hidden' : 'visible';
      this.openFrame = k < 1 ? requestAnimationFrame(step) : undefined;
    };
    this.openFrame = requestAnimationFrame(step);
  }
  private get key() { return 'flatwhite-pet:' + this.config.prefix; }

  /** A saved framing value, kept inside its range. */
  private framePref(name: 'fx' | 'fy' | 'zoom', fallback: number, min: number, max: number) {
    const v = Number(this.prefs[name]);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  }

  /** Puts the photo where the saved framing says: sized by zoom, offset so the chosen point sits in the circle. */
  private applyFrame() {
    const n = this.nodes;
    const zoom = this.framePref('zoom', PHOTO_ZOOM_DEFAULT, PHOTO_ZOOM_MIN, PHOTO_ZOOM_MAX);
    const fx = this.framePref('fx', 0.5, 0, 1);
    const fy = this.framePref('fy', 0.5, 0, 1);
    setStyleProp(n.photo, 'width', `${zoom}%`);
    setStyleProp(n.photo, 'height', `${zoom}%`);
    setStyleProp(n.photo, 'left', `${-(zoom - 100) * fx}%`);
    setStyleProp(n.photo, 'top', `${-(zoom - 100) * fy}%`);
    // The map's avatar uses the same framing, so both show the same crop.
    setStyleProp(n.mapAvatarPhoto, 'width', `${zoom}%`);
    setStyleProp(n.mapAvatarPhoto, 'height', `${zoom}%`);
    setStyleProp(n.mapAvatarPhoto, 'left', `${-(zoom - 100) * fx}%`);
    setStyleProp(n.mapAvatarPhoto, 'top', `${-(zoom - 100) * fy}%`);
    const input = n.zoomInput as HTMLInputElement;
    if (input.value !== String(zoom)) input.value = String(zoom);
    // The slider's fill follows the zoom, so it is never empty.
    input.style.setProperty('--v', `${((zoom - PHOTO_ZOOM_MIN) / (PHOTO_ZOOM_MAX - PHOTO_ZOOM_MIN)) * 100}%`);
  }

  private build() {
    if (this.nodes.card || !this.config.prefix) return;
    const style = el('style');
    style.textContent = css + glass;

    const card = el('article', 'pet light');
    this.nodes.card = card;

    // Header: name and status, then the framing and map buttons.
    const top = el('header', 'top');
    const who = el('div', 'who');
    this.nodes.name = el('h2', 'name');
    // Location chip beside the name: terrace, roaming, or the room Bermuda reports.
    this.nodes.chip = el('span', 'chip');
    this.nodes.chip.hidden = true;
    this.nodes.chipText = el('span', 'chip-text');
    // Three dots that fade in one after another, shown while the room is being worked out.
    const chipDots = el('span', 'chip-dots');
    chipDots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) chipDots.append(el('span'));
    this.nodes.chipDots = chipDots;
    // The status after Outside, in the same chip behind a divider: "Power Saving Zone", or "Last position · 12 min ago"
    // (updateTitle).
    this.nodes.seen = el('span', 'seen');
    this.nodes.seen.hidden = true;
    this.nodes.chip.append(this.nodes.chipText, chipDots, this.nodes.seen);
    who.append(this.nodes.name, this.nodes.chip);
    const actions = el('div', 'actions');
    const frameToggle = el('button', 'head-button frame-toggle');
    frameToggle.type = 'button';
    frameToggle.append(icon('mdi:crop'));
    frameToggle.addEventListener('click', () => {
      this.framing = !this.framing;
      this.animateOpen(this.framing ? 1 : 0);
      // Each time framing starts, the finger shows again.
      if (this.framing) this.nodes.finger?.classList.remove('moved');
      this.update();
    });
    this.nodes.frameToggle = frameToggle;
    const mapToggle = el('button', 'head-button map-toggle');
    mapToggle.type = 'button';
    this.nodes.mapIcon = icon('mdi:map-marker-outline');
    mapToggle.append(this.nodes.mapIcon);
    mapToggle.addEventListener('click', () => {
      this.showMap = !this.showMap;
      if (this.showMap) this.framing = false;
      this.update();
    });
    this.nodes.mapToggle = mapToggle;
    actions.append(frameToggle, mapToggle);
    top.append(who, actions);

    // Photo in a circle. Tapping it opens the tracker; while framing, dragging moves the picture.
    const stage = el('button', 'stage');
    stage.type = 'button';
    stage.title = 'More info';
    stage.setAttribute('aria-label', 'Open the tracker');
    stage.addEventListener('click', () => { if (!this.framing) moreInfo(this, `device_tracker.${this.config.prefix}`); });
    const frame = el('div', 'frame');
    this.nodes.frame = frame;
    const photo = el('img', 'photo');
    photo.alt = '';
    photo.draggable = false;
    this.nodes.photo = photo;
    this.nodes.fallback = el('span', 'photo-fallback');
    this.nodes.fallback.append(icon('mdi:paw'));
    // A swiping finger shows over the photo while framing, to suggest dragging it.
    const finger = el('span', 'finger');
    finger.append(icon('mdi:gesture-swipe'));
    frame.append(photo, this.nodes.fallback, finger);
    this.nodes.finger = finger;
    frame.addEventListener('pointerdown', (e) => {
      if (!this.framing) return;
      this.drag = { x: e.clientX, y: e.clientY, fx: this.framePref('fx', 0.5, 0, 1), fy: this.framePref('fy', 0.5, 0, 1) };
      frame.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    frame.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      // Once the photo has been moved, the finger fades out (see .finger.moved in pet.css).
      this.nodes.finger?.classList.add('moved');
      const zoom = this.framePref('zoom', PHOTO_ZOOM_DEFAULT, PHOTO_ZOOM_MIN, PHOTO_ZOOM_MAX);
      // Moving the finger across the whole overflow moves the picture across the whole overflow.
      const room = frame.clientWidth * ((zoom - 100) / 100);
      if (room <= 0) return;
      this.prefs.fx = String(unit(this.drag.fx - (e.clientX - this.drag.x) / room));
      this.prefs.fy = String(unit(this.drag.fy - (e.clientY - this.drag.y) / room));
      this.applyFrame();
    });
    const endDrag = () => {
      if (!this.drag) return;
      this.drag = undefined;
      savePrefs(this.key, this.prefs);
    };
    frame.addEventListener('pointerup', endDrag);
    frame.addEventListener('pointercancel', endDrag);
    stage.append(frame);
    this.nodes.stage = stage;

    // Framing tools, shown only while framing: a hint and the zoom slider.
    const framing = el('div', 'framing');
    const zoom = el('label', 'zoom');
    zoom.append(icon('mdi:magnify-plus-outline'), el('span', 'zoom-label', 'Zoom'));
    const zoomInput = el('input');
    zoomInput.type = 'range';
    zoomInput.min = String(PHOTO_ZOOM_MIN);
    zoomInput.max = String(PHOTO_ZOOM_MAX);
    zoomInput.step = '5';
    zoomInput.setAttribute('aria-label', 'Photo zoom');
    zoomInput.addEventListener('input', () => {
      this.prefs.zoom = zoomInput.value;
      savePrefs(this.key, this.prefs);
      this.applyFrame();
    });
    zoom.append(zoomInput);
    framing.append(zoom);
    this.nodes.framing = framing;
    this.nodes.zoomInput = zoomInput;

    // Map: OpenStreetMap tiles around the tracker, with a marker on its position.
    const map = el('div', 'map');
    const tiles = el('div', 'tiles');
    for (let i = 0; i < 9; i++) {
      const tile = el('img', 'tile');
      tile.alt = '';
      tile.draggable = false;
      // A tile that fails to load is hidden, so the map never shows broken-image icons.
      tile.addEventListener('error', () => { tile.style.visibility = 'hidden'; });
      tile.addEventListener('load', () => { tile.style.visibility = ''; });
      tiles.append(tile);
      this.tileImgs.push(tile);
    }
    // GPS accuracy circle, drawn around the tracker with its radius in pixels.
    const accuracy = el('span', 'accuracy');
    this.nodes.accuracy = accuracy;
    const marker = el('span', 'marker');
    marker.append(icon('mdi:paw'));
    const credit = el('a', 'credit', '© OpenStreetMap');
    credit.href = 'https://www.openstreetmap.org/copyright';
    credit.target = '_blank';
    credit.rel = 'noopener';
    const noPosition = el('p', 'no-position', 'No position yet');
    // Battery on the map, at the end of the bottom bar: the same reading as the footer, as just the percentage.
    const mapBattery = el('span', 'map-battery');
    this.nodes.mapBatteryDot = el('span', 'foot-dot');
    this.nodes.mapBatteryDot.setAttribute('aria-hidden', 'true');
    this.nodes.mapBatteryText = el('span');
    mapBattery.append(this.nodes.mapBatteryDot, this.nodes.mapBatteryText);
    // Track: a line through the recent fixes, drawn over the tiles. Its origin is the map's centre, so points are offsets from the tracker.
    const track = document.createElementNS(SVG_NS, 'svg');
    track.setAttribute('class', 'track');
    track.setAttribute('aria-hidden', 'true');
    const trackLine = document.createElementNS(SVG_NS, 'polyline');
    trackLine.setAttribute('class', 'track-line');
    const dotPath = document.createElementNS(SVG_NS, 'path');
    dotPath.setAttribute('class', 'track-dots');
    track.append(trackLine, dotPath);
    this.trackLine = trackLine;
    this.dotPath = dotPath;
    // Live tracking: turns the tracker's live tracking switch on or off. Blue while on.
    const liveBtn = el('button', 'map-btn live-btn', 'Live tracking');
    liveBtn.type = 'button';
    liveBtn.prepend(icon('mdi:crosshairs-gps'));
    liveBtn.addEventListener('click', () => {
      const switchId = `switch.${this.config.prefix}_live_tracking`;
      const on = this.data?.states[switchId]?.state === 'on';
      this.data?.callService('switch', on ? 'turn_off' : 'turn_on', { entity_id: switchId });
    });
    this.nodes.liveBtn = liveBtn;
    // Zoom buttons, bottom right, above the bottom bar.
    const zoomCtrl = el('div', 'zoom-ctrl');
    const zoomIn = el('button', 'map-btn zoom-in');
    zoomIn.type = 'button';
    zoomIn.setAttribute('aria-label', 'Zoom in');
    zoomIn.title = 'Zoom in';
    zoomIn.append(icon('mdi:plus'));
    zoomIn.addEventListener('click', () => this.setMapZoom(this.mapZoom + 1));
    const zoomOut = el('button', 'map-btn zoom-out');
    zoomOut.type = 'button';
    zoomOut.setAttribute('aria-label', 'Zoom out');
    zoomOut.title = 'Zoom out';
    zoomOut.append(icon('mdi:minus'));
    zoomOut.addEventListener('click', () => this.setMapZoom(this.mapZoom - 1));
    zoomCtrl.append(zoomIn, zoomOut);
    this.nodes.zoomIn = zoomIn;
    this.nodes.zoomOut = zoomOut;

    // History: a segmented selector of windows (2H, 8H, 24H), like the Coffee card's steam selector. The showing window toggles it off.
    const historyGroup = el('div', 'segmented history');
    historyGroup.setAttribute('role', 'group');
    historyGroup.setAttribute('aria-label', 'History window');
    historyGroup.append(icon('mdi:history'));
    for (const value of HISTORY_RANGES.map(String)) {
      const seg = el('button', 'segment', `${value}H`);
      seg.type = 'button';
      seg.dataset.value = value;
      seg.setAttribute('aria-label', `Show the last ${value} hours`);
      // Tapping the window that is showing turns History off; tapping another window shows that one.
      seg.addEventListener('click', () => {
        const hours = Number(value);
        if (this.historyOn && this.historyHours === hours) {
          this.historyOn = false;
        } else {
          this.historyOn = true;
          this.historyHours = hours;
          this.historyLoaded = false;
        }
        this.update();
      });
      historyGroup.append(seg);
    }
    this.nodes.historyGroup = historyGroup;

    // One bar along the bottom, like the merged location chip: Live Tracking, History and the battery, each behind a divider.
    const mapActions = el('div', 'map-actions');
    const divider = () => {
      const d = el('span', 'bar-divider');
      d.setAttribute('aria-hidden', 'true');
      return d;
    };
    mapActions.append(liveBtn, divider(), historyGroup, divider(), mapBattery);
    this.nodes.mapBattery = mapBattery;
    // The cat's photo in the top left corner, cut out the same way as on the photo view.
    const mapAvatar = el('div', 'map-avatar');
    mapAvatar.setAttribute('aria-hidden', 'true');
    const mapAvatarPhoto = el('img', 'map-avatar-photo');
    mapAvatarPhoto.alt = '';
    mapAvatarPhoto.draggable = false;
    this.nodes.mapAvatarPhoto = mapAvatarPhoto;
    mapAvatar.append(mapAvatarPhoto);
    map.append(tiles, track, accuracy, marker, credit, noPosition, mapActions, zoomCtrl, mapAvatar);
    this.nodes.map = map;
    this.nodes.tiles = tiles;
    this.nodes.marker = marker;
    this.nodes['no-position'] = noPosition;

    // Sleep, rest, weight and health.
    const metrics = el('ul', 'metrics');
    this.nodes.metrics = metrics;
    for (const [key, label, glyph] of METRICS) {
      const item = el('li', `metric ${key}`);
      const value = el('span', 'metric-value');
      item.append(icon(glyph), el('span', 'metric-label', label), value);
      this.nodes[`metric-${key}`] = item;
      this.nodes[`value-${key}`] = value;
      metrics.append(item);
    }

    // Bottom line: battery, with a coloured dot, like the humidifier and dishwasher footers.
    const footer = el('footer', 'foot');
    const batteryItem = el('span', 'foot-item');
    this.nodes.batteryDot = el('span', 'foot-dot');
    this.nodes.batteryDot.setAttribute('aria-hidden', 'true');
    this.nodes.batteryText = el('span');
    batteryItem.append(this.nodes.batteryDot, this.nodes.batteryText);
    footer.append(batteryItem);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    // Two views share one spot: the photo view and the map view. They fade into each other.
    const photoGroup = el('div', 'group photo-group');
    // The crop slider opens above the tiles and pushes them down.
    const framingWrap = el('div', 'framing-wrap');
    framingWrap.append(framing);
    // The tiles sit in a wrapper with a fixed fade below them (see .metrics-wrap in pet.css).
    const metricsWrap = el('div', 'metrics-wrap');
    metricsWrap.append(metrics);
    photoGroup.append(stage, framingWrap, metricsWrap, footer);
    const mapGroup = el('div', 'group map-group');
    mapGroup.append(map);
    this.nodes.photoGroup = photoGroup;
    this.nodes.mapGroup = mapGroup;
    const stack = el('div', 'stack');
    stack.append(photoGroup, mapGroup);

    card.append(top, stack, this.nodes.error);
    this.root.replaceChildren(style, card);
  }

  /** Sets the map zoom within its range, remembers it, and reloads the tiles at the new zoom. */
  private setMapZoom(zoom: number) {
    const next = Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, zoom));
    if (next === this.mapZoom) return;
    this.mapZoom = next;
    this.prefs.mapZoom = String(next);
    savePrefs(this.key, this.prefs);
    this.tileKey = '';
    this.update();
  }

  /** The tracker's fixes over the last `windowMs`, oldest first. Live use drops repeats of the same spot; `keepAll` keeps every reported fix. */
  private fetchTrack(p: string, windowMs: number, max: number, keepAll = false): Promise<TrackPoint[]> {
    const id = `device_tracker.${p}`;
    const call = this.data?.callWS;
    if (!call) return Promise.resolve([]);
    const end = new Date();
    const start = new Date(end.getTime() - windowMs);
    return call({
      type: 'history/history_during_period',
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      entity_ids: [id],
      minimal_response: false,
      no_attributes: false,
      significant_changes_only: false,
    }).then((res) => {
      const rows: Array<{ a?: Record<string, unknown>; lu?: number; last_updated?: string }> = res?.[id] ?? [];
      const points: TrackPoint[] = [];
      for (const r of rows) {
        const lat = Number(r.a?.latitude);
        const lon = Number(r.a?.longitude);
        const t = typeof r.lu === 'number' ? r.lu * 1000 : Date.parse(r.last_updated ?? '');
        if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(t)) points.push({ lat, lon, t });
      }
      return keepAll ? sortFixes(points).slice(-max) : mergeTrack(points, max);
    });
  }

  /** Loads the last two hours of fixes, so the live track starts where the tracker has been, not where the card was opened. */
  private loadTrack(p: string) {
    this.trackLoading = true;
    this.fetchTrack(p, TRACK_WINDOW_MS, TRACK_MAX)
      .then((past) => { this.track = mergeTrack([...past, ...this.track]); this.trackLoaded = true; })
      .catch(() => { this.trackLoaded = true; })
      .finally(() => { this.trackLoading = false; this.update(); });
  }

  /** Loads the chosen History window: every reported fix, so each connects to the next one in time. */
  private loadHistory(p: string) {
    this.historyLoading = true;
    this.fetchTrack(p, this.historyHours * 60 * 60 * 1000, TRACK_HISTORY_MAX, true)
      .then((points) => { this.history = points; this.historyLoaded = true; })
      .catch(() => { this.historyLoaded = true; })
      .finally(() => { this.historyLoading = false; this.update(); });
  }

  /** Draws the track as offsets from the tracker's tile position, which sits at the map's centre. History shows the chosen window; otherwise the live track, which stays until live tracking starts again. */
  private drawTrack(x: number, y: number) {
    if (!this.trackLine) return;
    const pts = this.historyOn ? (this.historyLoaded ? this.history : []) : this.track;
    const points = pts
      .map((pt) => {
        const q = tileOf(pt.lat, pt.lon, this.mapZoom);
        return `${Math.round((q.x - x) * TILE)},${Math.round((q.y - y) * TILE)}`;
      })
      .join(' ');
    if (points !== this.trackPoints) {
      this.trackPoints = points;
      this.trackLine.setAttribute('points', points);
      // Zero-length segments with round caps draw as a dot at each fix.
      if (this.dotPath) {
        const d = pts
          .map((pt) => {
            const q = tileOf(pt.lat, pt.lon, this.mapZoom);
            return `M${Math.round((q.x - x) * TILE)} ${Math.round((q.y - y) * TILE)}h0`;
          })
          .join('');
        this.dotPath.setAttribute('d', d);
      }
    }
  }

  private update() {
    const n = this.nodes;
    if (!n.card || !this.data || !this.config.prefix) return;
    const h = this.data;
    const p = this.config.prefix;
    const st = (suffix: string) => h.states[`sensor.${p}_${suffix}`];
    const tracker = h.states[`device_tracker.${p}`] as TrackedEntity | undefined;
    const batteryEntity = st('battery');
    const charging = h.states[`binary_sensor.${p}_charging`]?.state === 'on';
    const pct = clamp(num(batteryEntity?.state));
    const hasPct = Number.isFinite(pct);

    // Name: the card's own name, else the tracker's name in Home Assistant, else the entity prefix.
    const friendly = tracker?.attributes.friendly_name;
    const name = this.config.name || (typeof friendly === 'string' && friendly) || titleCase(p.split('_').pop() ?? 'Pet');
    const slug = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pet';
    const photoSrc = photoUrl(this.config.photo || `pet-${slug}.webp`);
    bindPhoto(n.photo as HTMLImageElement, photoSrc, n.fallback);
    bindPhoto(n.mapAvatarPhoto as HTMLImageElement, photoSrc);

    const tone = charging ? 'charging' : !hasPct ? 'unknown' : pct >= 40 ? 'ok' : pct >= 20 ? 'low' : 'empty';
    const dark = this.getAttribute('appearance') ? this.getAttribute('appearance') === 'dark' : !!h.themes?.darkMode;

    const cls = `pet ${dark ? 'dark' : 'light'} tone-${tone}${this.framing ? ' framing-mode' : ''}`;
    if (n.card.className !== cls) n.card.className = cls;
    n.card.dataset.place = tracker?.state === 'home' ? 'home' : tracker?.state === 'not_home' ? 'away' : 'unknown';

    setText(n.name, name);

    // Location chip: the sensors' reading now, shown only once it has held for two minutes (see renderChip).
    this.chipRaw = this.locationChip(h);
    this.renderChip();

    // Roaming (live tracking on or off, not in power saving) shows the map; not roaming shows the photo.
    // Only a change of state switches the view, so a manual choice holds until the next change.
    const liveSwitch = h.states[`switch.${p}_live_tracking`]?.state;
    const roaming = liveSwitch === 'on' || liveSwitch === 'off';
    if (roaming !== this.wasRoaming) {
      this.showMap = roaming;
      if (roaming) this.framing = false;
    }
    this.wasRoaming = roaming;

    // Photo or map. The header's framing button belongs to the photo view only.
    n.photoGroup.classList.toggle('off', this.showMap);
    n.mapGroup.classList.toggle('off', !this.showMap);
    n.frameToggle.classList.toggle('off', this.showMap);
    n.frameToggle.setAttribute('aria-pressed', String(this.framing));
    n.frameToggle.setAttribute('aria-label', this.framing ? 'Done framing' : 'Frame photo');
    n.frameToggle.title = this.framing ? 'Done framing' : 'Frame photo';
    // The slider's height, so the tiles can slide down by exactly that much (see .metrics in pet.css).
    // Measured just before the next frame, once every card has updated: read here, in the middle of the home card's
    // update, it forced a layout while other cards were half done and the page briefly shorter, and at the bottom of
    // the page Safari moved the page up by that much.
    if (!this.sliderFrame) this.sliderFrame = requestAnimationFrame(() => {
      this.sliderFrame = 0;
      const h = `${n.framing.offsetHeight}px`;
      if (n.card.style.getPropertyValue('--slider-h') !== h) n.card.style.setProperty('--slider-h', h);
    });
    this.applyFrame();
    // The icon fades to its new glyph when the view changes, not on every update.
    const nextIcon = this.showMap ? 'mdi:image-outline' : 'mdi:map-marker-outline';
    if (n.mapIcon.getAttribute('icon') !== nextIcon) {
      setAttr(n.mapIcon, 'icon', nextIcon);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) n.mapIcon.animate([{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'ease-out' });
    }
    n.mapToggle.setAttribute('aria-pressed', String(this.showMap));
    n.mapToggle.setAttribute('aria-label', this.showMap ? 'Show photo' : 'Show map');
    n.mapToggle.title = this.showMap ? 'Show photo' : 'Show map';

    // Bottom line: battery and activity
    const shown = hasPct ? `${Math.round(pct)}%` : '—';
    const batteryLabel = charging ? `Charging ${shown}` : hasPct ? `Battery ${shown}` : 'Battery unavailable';
    setText(n.batteryText, batteryLabel);
    // On the map bar only the percentage fits; the full reading is in its tooltip.
    setText(n.mapBatteryText, shown);
    n.mapBattery.title = batteryLabel;
    n.mapBattery.setAttribute('aria-label', batteryLabel);
    n.batteryDot.dataset.level = tone;
    n.mapBatteryDot.dataset.level = tone;

    const activeMin = num(st('activity_time')?.state);
    const goalMin = num(st('daily_goal')?.state);
    const hasGoal = Number.isFinite(goalMin) && goalMin > 0;
    setText(n['value-activity'], Number.isFinite(activeMin)
      ? hasGoal ? `${Math.round(activeMin)} of ${Math.round(goalMin)} min` : duration(activeMin)
      : 'Unavailable');

    // Sleep, rest, weight and health
    setText(n['value-night'], duration(num(st('night_sleep')?.state)));
    setText(n['value-day'], duration(num(st('day_sleep')?.state)));
    const weight = num(st('weight')?.state);
    setText(n['value-weight'], Number.isFinite(weight) ? `${weight} kg` : 'Unavailable');
    const heart = st('resting_heart_rate_status')?.state;
    const breath = st('resting_respiratory_rate_status')?.state;
    setText(n['value-heart'], status(heart));
    setText(n['value-breath'], status(breath));
    n['metric-heart'].classList.toggle('warn', heart === 'elevated');
    n['metric-breath'].classList.toggle('warn', breath === 'elevated');

    // Map: tiles around the tracker only while the map is on; the marker follows the position.
    const lat = tracker?.attributes.latitude;
    const lon = tracker?.attributes.longitude;
    const hasPos = typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon);
    const accuracy = Number(tracker?.attributes.gps_accuracy);

    // Track: recorded only while live tracking is on. Turning it on loads the last two hours from history, then each new fix is added.
    const tracking = h.states[`switch.${p}_live_tracking`]?.state === 'on';
    // Off: the last track stays on the map until live tracking starts again.
    if (!tracking) {
      this.trackLoaded = false;
    } else {
      if (hasPos) {
        const t = parseDate(tracker?.last_reported)?.getTime() ?? Date.now();
        this.track = mergeTrack([...this.track, { lat: Number(lat), lon: Number(lon), t }]);
      }
      if (!this.trackLoaded && !this.trackLoading) this.loadTrack(p);
    }
    if (this.historyOn && !this.historyLoaded && !this.historyLoading) this.loadHistory(p);

    // Live tracking button: blue while the switch is on, disabled while the tracker can't be switched.
    const liveState = h.states[`switch.${p}_live_tracking`]?.state;
    n.liveBtn.classList.toggle('on', tracking);
    (n.liveBtn as HTMLButtonElement).disabled = liveState !== 'on' && liveState !== 'off';
    n.liveBtn.setAttribute('aria-pressed', String(tracking));
    n.historyGroup.querySelectorAll<HTMLElement>('.segment').forEach((seg) => {
      const selected = this.historyOn && Number(seg.dataset.value) === this.historyHours;
      seg.classList.toggle('selected', selected);
      seg.setAttribute('aria-pressed', String(selected));
    });
    // Zoom buttons stop at the ends of their range.
    (n.zoomIn as HTMLButtonElement).disabled = this.mapZoom >= MAP_ZOOM_MAX;
    (n.zoomOut as HTMLButtonElement).disabled = this.mapZoom <= MAP_ZOOM_MIN;

    // Power saving: the live tracking switch is unavailable (GPS stops reporting then). Read by the status chip.
    this.inPowerSaving = liveState === 'unavailable';
    this.powerSavingSince = this.inPowerSaving ? parseDate(h.states[`switch.${p}_live_tracking`]?.last_changed) : undefined;
    // The card's state copy may not carry last_reported, so fall back to last_updated.
    this.lastReported = parseDate(tracker?.last_reported ?? tracker?.last_updated);
    this.updateTitle();
    n.tiles.hidden = !hasPos;
    n.marker.hidden = !hasPos;
    n.accuracy.hidden = !hasPos || !Number.isFinite(accuracy);
    n['no-position'].hidden = hasPos;
    if (this.showMap && hasPos) {
      const zoom = this.mapZoom;
      const { x, y } = tileOf(Number(lat), Number(lon), zoom);
      const tx = Math.floor(x);
      const ty = Math.floor(y);
      const key = `${zoom}/${tx}/${ty}`;
      if (this.tileKey !== key) {
        this.tileKey = key;
        this.tileImgs.forEach((img, i) => {
          const dx = (i % 3) - 1;
          const dy = Math.floor(i / 3) - 1;
          img.src = `https://tile.openstreetmap.org/${zoom}/${tx + dx}/${ty + dy}.png`;
        });
      }
      // The 3 × 3 block starts one tile above and left of the tracker's tile. Offset it so the exact position sits in the middle of the map.
      // Whole pixels only: a half-pixel offset leaves a faint seam between tiles, showing the background through it.
      setStyleProp(n.tiles, 'left', `calc(50% - ${Math.round((x - (tx - 1)) * TILE)}px)`);
      setStyleProp(n.tiles, 'top', `calc(50% - ${Math.round((y - (ty - 1)) * TILE)}px)`);
      this.drawTrack(x, y);
      // The accuracy circle's radius: GPS accuracy in metres, converted to pixels at this latitude and zoom.
      if (Number.isFinite(accuracy)) {
        const diameter = (2 * accuracy) / metresPerPixel(Number(lat), this.mapZoom);
        setStyleProp(n.accuracy, 'width', `${diameter}px`);
        setStyleProp(n.accuracy, 'height', `${diameter}px`);
      }
    }

    const missing = !tracker && !batteryEntity;
    setText(n.error, missing ? `No Tractive entities found for "${p}". Check the prefix and the Tractive integration.` : '');
    n.error.hidden = !missing;
  }
}

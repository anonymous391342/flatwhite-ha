import { el, icon, button, moreInfo, setText, setAttr, loadPrefs, savePrefs, type Hass, type Entity } from './types';
import css from './maintenance.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { onPillPicks, picked, pillPicks, readPillPicks, savePillPicks } from './pill-picks';

/**
 * Maintenance card: everything in the house that wears out, runs low or wants attention, in one place.
 *
 * Found on its own from the entity ids, so nothing has to be listed:
 *  - consumables: filters, brushes, mop parts, ink and toner, dishwasher salt and rinse aid, TwinDos / detergent (sensors in %),
 *    with the "… time left" sensor beside them and the integration's "Reset …" button once the part is replaced;
 *  - batteries (sensor.…_battery / …_battery_level);
 *  - problems (binary sensors of class problem that are on, e.g. a vacuum's dock or a coffee machine's empty tank);
 *  - updates waiting to be installed (update.* that are on), installable from the card;
 *  - cleaning that is overdue (sensor.…_last_cleaning…), with a Backflush / Self clean button when the device has one;
 *  - your own tasks (`tasks:`): something to do every so many days, counted from the day it was last done, which a
 *    date helper keeps (input_datetime). Done sets it to now, so the next one falls that many days later, whatever day it was;
 *  - a robot's station tanks, the way the MOVA automations decide it: the dirty tank needs emptying when the
 *    "dirty tank needs emptying" helper is on and the tank is back in the station (taken out means it is being emptied),
 *    the clean tank when the robot's low-water warning is set.
 *
 * Three columns, Needs attention, Coming up and All good; the settings button turns the last two off, and the card
 * says how wide it wants to be (data-size 1–3 on the element) so the home card's bento gives it one, two or three widths.
 *
 * Shown inside the Flatwhite home card (`maintenance: true` or a config object); not offered on its own in the card picker.
 * Reads only the entities it shows, so the home card's HassGate keeps skipping updates that change nothing here.
 */
export interface MaintenanceConfig {
  type?: string;
  name?: string;
  /** Entity ids to leave out; a trailing * matches any rest (e.g. "sensor.kitchen_robot_vacuum_*"). */
  exclude?: string[];
  /** Extra entities to watch that the names don't give away: a sensor in % or a problem binary sensor. */
  include?: string[];
  /** At or below these (%) a part needs attention / is coming up. Defaults 10 and 25. */
  urgent_at?: number;
  soon_at?: number;
  /** Batteries: at or below these (%) they need attention / are coming up. Defaults 15 and 30. */
  battery_urgent_at?: number;
  battery_soon_at?: number;
  /** Days after the last cleaning before it is due. Default 14. */
  clean_days?: number;
  batteries?: boolean;
  updates?: boolean;
  /** Your own recurring tasks, each counted from the day it was last done. */
  tasks?: MaintenanceTask[];
  /** The helper an automation turns on after a mopping run, e.g. input_boolean.mova_z60_dirty_tank_needs_emptying. Found on its own when its id ends in dirty_tank_needs_emptying. */
  dirty_tank_flag?: string;
}

/** A task you set: due `every_days` after the day it was last done (a date helper), however late it was done. */
export interface MaintenanceTask {
  name: string;
  /** input_datetime with a date (and a time), set to now by the card's Done button. Not needed with `next`. */
  last_done?: string;
  /**
   * Due on the date an entity gives instead of every N days, e.g. a Waste Collection Schedule sensor with a bin's next
   * pickup. No Done: it needs attention from `attention_days` before the date until the day is over, then the entity
   * moves on to its next date.
   */
  next?: string;
  /** With `next`: days before the date that it needs attention (2: from two days before). Default 0. */
  attention_days?: number;
  /** With `next`: the word before the date, e.g. "Pickup" for "Pickup Saturday". Default "Due". */
  next_label?: string;
  /** Days from the day it was done to the day it is due again. Default 7. */
  every_days?: number;
  icon?: string;
  /** Where or what, under the name (e.g. "Linea Micra"). */
  device?: string;
  /** Days ahead that it shows under Coming up. Default 1 (the day before). */
  soon_days?: number;
  /**
   * Only a must while this is on (e.g. binary_sensor.tick_season). While it is off the task never turns red or yellow:
   * once due it waits under Keep in mind, until the season comes or it is done.
   */
  season?: string;
  /** Under Keep in mind, why it can wait. Default "Out of season". */
  off_season?: string;
  /** Icon while it waits under Keep in mind (e.g. a frost icon for "too cold"). Default: the task's icon. */
  off_icon?: string;
  /** Entity that is on while rain is coming or falling (e.g. binary_sensor.rain_soon); it waits then too. */
  rain?: string;
  /** Icon while the rain entity is on. Default "mdi:weather-rainy". */
  rain_icon?: string;
  /** How long each part of it lasts, when they differ (e.g. { Ticks: 21, Fleas: 30 }): the row says which ran out. */
  lasts?: Record<string, number>;
  /** The button's word. Default "Done". */
  done_label?: string;
  /** Also a pill in Happening now from the day it is due until it is done (the Done button moves it on). */
  pill?: boolean;
  /**
   * An entity that is on while the task's countdown is paused (e.g. binary_sensor.humidifiers_stored, on while the
   * humidifiers are dried and put away). Paused, the days left stay as they were when the pause began, read from
   * `paused_since`; an automation moves `last_done` on by the paused time when the pause ends.
   */
  paused?: string;
  /** When the pause began (an input_datetime). Without it the countdown pauses from today. */
  paused_since?: string;
  /** Why it is paused, in the row. Default "Paused". */
  paused_label?: string;
  /**
   * A question as a pill in Happening now while `when` (an input_boolean) is on, e.g. whether the humidifiers were cleaned
   * before they were stored. ✓ marks the task done now (with a pause, the full interval then waits for the next use);
   * ✗ keeps the countdown. Either answer turns `when` off. Home Assistant decides when to ask.
   */
  ask?: { when: string; question?: string };
  /**
   * A switch (input_boolean) for a mode the task is done in, e.g. the coffee machine's maintenance mode that keeps it
   * from going to standby. A button turns it on; while it is on the row stays under Needs attention with its buttons
   * showing, and Done turns it off again.
   */
  mode?: string;
  /** The mode button's word. Default "Maintenance mode". */
  mode_label?: string;
  /** Switched on with the mode (e.g. the coffee machine, so its maintenance can start; one that is on stays on). */
  turn_on?: string;
  /** Switched off when Done is tapped (e.g. the coffee machine, once its maintenance is finished). */
  turn_off?: string;
}

/**
 * When a task is due, in whole days from today (0 today, below 0 overdue). Counted in calendar days in the local time
 * zone, so a task done late on Friday is due the Friday after, any time that day. The helper's date is read as local,
 * as Home Assistant shows it. Undefined when it has no date yet.
 */
export function taskDue(lastDone: string | undefined, everyDays: number, now = new Date()): { due: Date; days: number } | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(lastDone ?? '');
  if (!m) return undefined;
  const due = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + everyDays);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { due, days: Math.round((due.getTime() - today.getTime()) / 86400000) };
}

/**
 * The date an entity gives, as a local day: the earliest date among its attributes' keys (how Waste Collection
 * Schedule lists its pickups), else a date in its state ("2026-12-19", or "on Sat, 19.12.2026"). Undefined without one.
 */
export function entityDate(e: { state: string; attributes?: Record<string, unknown> } | undefined): Date | undefined {
  if (!e) return undefined;
  const keys = Object.keys(e.attributes ?? {}).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(keys[0] ?? e.state);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const de = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(e.state);
  return de ? new Date(Number(de[3]), Number(de[2]) - 1, Number(de[1])) : undefined;
}

/** Keep in mind (mind): due, but only worth doing when the season says so. */
type Severity = 'urgent' | 'soon' | 'mind' | 'ok';
type Kind = 'part' | 'battery' | 'problem' | 'update' | 'clean' | 'tank' | 'task';
interface Call { domain: string; service: string; entity: string }
interface Action { label: string; domain: string; service: string; entity: string; /** Made when it runs (Done's time is the moment of the tap). */ data?: () => Record<string, unknown>; /** Run after it, in order (Done also ends a mode and switches a machine off). */ also?: Call[]; /** Sent before it, without waiting for an answer (the mode button switches the machine on first, the slow part). */ first?: Call[]; }
interface Item {
  id: string;
  /** A task's days until due (negative: overdue), so the most due comes first. */
  due?: number;
  kind: Kind;
  severity: Severity;
  title: string;
  device: string;
  detail: string;
  icon: string;
  /** 0–100 for a meter, undefined for none. */
  level?: number;
  /** A colour for the meter (ink cartridges show their own). */
  tint?: string;
  action?: Action;
  /** A second button before the action, run on one tap (it only starts a mode). */
  extra?: Action;
  /** A mode is on: the row keeps its buttons showing. */
  active?: boolean;
  /** The task's own `pill: true`: picked for Happening now until picks are saved in the settings. */
  pill?: boolean;
  progress?: number;
  area?: string;
  /** Shown instead of the percentage (the salt sensor's Full / Low / Empty). */
  valueText?: string;
}

const RANK: Record<Severity, number> = { urgent: 0, soon: 1, mind: 2, ok: 3 };
const PREFS = 'flatwhite-maintenance';
const ARM_MS = 4000;
const START_MS = 60000;

/* Motion: quick out, springy in. Everything is skipped when the system asks for reduced motion. */
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';
const LIST_GAP = 6;
interface RowNodes { main: HTMLButtonElement; pick: HTMLElement; glyph: HTMLElement; title: HTMLElement; sub: HTMLElement; subStem: HTMLElement; subNum: HTMLElement; meter: HTMLElement; fill: HTMLElement; value: HTMLElement; action: HTMLButtonElement; label: HTMLElement; extra: HTMLButtonElement; extraLabel: HTMLElement; item?: Item; }
interface Entry { id: string; build: () => HTMLElement; patch: (li: HTMLElement) => void; }

const PART = /(filter|brush|_ink$|toner|salt|rinse_aid|twindos|detergent|mop|scale_inhibitor|descal|consumable|dust_bag|drum|_tank_left$)/;
const PART_SKIP = /(time_left|_status$|_count$|_area$|_progress$|_cleaning_time|signal|humidity)/;
const BATTERY = /^sensor\..+_battery(_level)?$/;
const PROBLEM = /^binary_sensor\..+_(problem|maintenance|fault|error|water_tank_empty|filter_.+)$/;
const CLEANING = /^sensor\..+_last_cleaning(_time)?$/;
const RESET = /^button\.(.+)_reset_(.+)$/;
const TANK_STATUS = /^sensor\.(.+)_dirty_water_tank_status$/;
const TANK_FLAG = /^input_boolean\..*dirty_tank_needs_emptying$/;
/** Dock problems the tank logic answers already: shown twice they would contradict it (the tank is "missing" while it is being emptied). */
const TANK_CODE = /water_tank|low_water|clean_water|dirty_water/;
const CLEAN_BUTTON = /^button\.(.+)_(start_backflush|backflush|self_clean|descale|start_descaling)$/;

const INK: Record<string, string> = { black: 'var(--fg)', cyan: '#12b5e5', magenta: '#e0218a', yellow: '#f5c400' };

const ICONS: [RegExp, string][] = [
  [/_ink$|toner/, 'mdi:water'],
  [/side_brush/, 'mdi:broom'],
  [/brush|roller/, 'mdi:brush-variant'],
  [/mop/, 'mdi:spray-bottle'],
  [/nanoprotect|pre_filter|filter/, 'mdi:air-filter'],
  [/salt/, 'mdi:shaker-outline'],
  [/rinse_aid/, 'mdi:water-plus-outline'],
  [/twindos|detergent/, 'mdi:bottle-tonic-outline'],
  [/scale|descal/, 'mdi:water-check-outline'],
  [/tank/, 'mdi:cup-water'],
];

function sentence(text: string) {
  return text.trim().split(/\s+/).map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w)).join(' ').replace(/^./, c => c.toUpperCase());
}
function num(e?: Entity) { const v = Number(e?.state); return e && e.state !== '' && Number.isFinite(v) ? v : undefined; }
function batteryIcon(v: number) { const step = Math.max(10, Math.min(100, Math.round(v / 10) * 10)); return step === 100 ? 'mdi:battery' : `mdi:battery-${step}`; }
function duration(hours: number) { return hours >= 48 ? `${Math.round(hours / 24)} days left` : `${Math.round(hours)} h left`; }
function daysAgo(t: number) { const d = Math.floor((Date.now() - t) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; }

export class FlatwhiteMaintenanceCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: MaintenanceConfig = {};
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private ids: { parts: string[]; batteries: string[]; problems: string[]; updates: string[]; cleaning: string[]; buttons: string[]; tanks: string[]; flags: string[] } = { parts: [], batteries: [], problems: [], updates: [], cleaning: [], buttons: [], tanks: [], flags: [] };
  private idsFor = -1;
  private armed?: string;
  private armTimer?: ReturnType<typeof setTimeout>;
  private busy = new Set<string>();
  private rows = new WeakMap<HTMLElement, RowNodes>();
  /** What each element is fading to, so a second update mid-fade does not start it over. */
  private next = new WeakMap<HTMLElement, string>();
  private hiding = new WeakSet<HTMLElement>();
  /** The value a crossfading number shows (its text also holds the fading-out one for a moment). */
  private values = new WeakMap<HTMLElement, string>();
  /** False until the first paint is on screen: the card appears as it is, only later changes move. */
  private painted = false;
  /** Updates sent to Home Assistant that have not shown up as installing yet: until when the button stays "Starting…". */
  private starting = new Map<string, number>();
  private prefs = loadPrefs(PREFS);
  private sheet?: HTMLDialogElement;
  private tick?: ReturnType<typeof setInterval>;
  /** While picking pills for Happening now: the rows ticked so far (saved only with Save). */
  private picking?: Set<string>;
  private pickSaving = false;
  private pickError = '';
  private unPicks?: () => void;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: MaintenanceConfig) {
    this.config = { ...config };
    this.idsFor = -1;
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; if (pillPicks() === undefined) void readPillPicks(value); this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() {
    this.build();
    this.unPicks?.();
    this.unPicks = onPillPicks(() => this.update());
    // Picks saved on another device show up when the card comes back, and every ten minutes.
    void readPillPicks(this.data, true);
    this.update();
    this.tick = setInterval(() => { void readPillPicks(this.data, true); this.update(); }, 10 * 60000);
  }
  disconnectedCallback() { if (this.tick) clearInterval(this.tick); if (this.armTimer) clearTimeout(this.armTimer); this.unPicks?.(); this.unPicks = undefined; }

  /** What needs attention and is picked for Happening now (the home card shows them as pills). */
  attentionItems(): { id: string; title: string; device: string; detail: string; icon: string; due?: number; kind: string }[] {
    if (!this.data) return [];
    this.discover();
    return this.items().filter(i => i.severity === 'urgent' && picked(i.id, !!i.pill)).map(({ id, title, device, detail, icon, due, kind }) => ({ id, title, device, detail, icon, due, kind }));
  }
  getCardSize() { return 5; }
  getGridOptions() { const size = 1 + Number(this.shows('soon')) + Number(this.shows('fine')); return { columns: size * 4, rows: 5, min_columns: 4, min_rows: 4 }; }

  private s(id?: string): Entity | undefined { return id ? this.data?.states[id] : undefined; }

  private applyAppearance() {
    const dark = this.getAttribute('appearance') === 'dark';
    for (const node of [this.nodes.card, this.sheet]) {
      if (!node) continue;
      node.classList.toggle('dark', dark);
      node.classList.toggle('light', !dark);
    }
  }

  /** Which columns are on: Needs attention always, Coming up and All good unless turned off in the settings (all of them while picking pills). */
  private shows(column: 'soon' | 'fine') { return !!this.picking || this.prefs[column] !== '0'; }
  /** Coming up without a column of its own, stacked under Needs attention: the card keeps its width. */
  private stacked() { return !this.picking && !this.shows('soon') && this.prefs.stack === '1'; }

  private build() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'maintenance light');
    this.nodes.card = card;

    const head = el('header');
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    const status = el('p', 'status');
    this.nodes.dot = el('span', 'dot');
    this.nodes.statusText = el('span');
    status.append(this.nodes.dot, this.nodes.statusText);
    titles.append(this.nodes.name, status);
    // While picking pills: what it is for, Cancel and Save, in place of the settings button.
    const pickBar = el('div', 'pick-bar');
    this.nodes.pickNote = el('span', 'pick-note');
    const cancel = el('button', 'action') as HTMLButtonElement;
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => { this.picking = undefined; this.pickError = ''; this.update(); });
    const save = el('button', 'action save') as HTMLButtonElement;
    save.type = 'button';
    save.textContent = 'Save';
    save.addEventListener('click', () => void this.savePicks());
    this.nodes.pickSave = save;
    pickBar.append(this.nodes.pickNote, cancel, save);
    pickBar.hidden = true;
    this.nodes.pickBar = pickBar;
    const settings = button('Maintenance settings', 'mdi:dots-horizontal', () => this.openSettings(), 'icon-button settings');
    this.nodes.settings = settings;
    head.append(titles, pickBar, settings);

    const body = el('div', 'columns');
    // Keep in mind is no column of its own: it sits in the first column, under Needs attention (and Coming up when stacked).
    for (const [key, label] of [['urgent', 'Needs attention'], ['soon', 'Coming up'], ['mind', 'Keep in mind'], ['fine', 'All good']] as const) {
      const section = el('section', `group ${key}`);
      const h = el('div', 'section-head');
      h.append(el('span', '', label));
      const count = el('span', 'count');
      h.append(count);
      const list = el('ul', 'items');
      section.append(h, list);
      this.nodes[`${key}Section`] = section;
      this.nodes[`${key}Count`] = count;
      this.nodes[`${key}List`] = list;
      body.append(section);
    }

    this.nodes.footer = el('button', 'footer');
    (this.nodes.footer as HTMLButtonElement).type = 'button';
    const footerIcon = el('span', 'footer-icon');
    footerIcon.append(icon('mdi:home-assistant'));
    this.nodes.footerText = el('span');
    this.nodes.footer.append(footerIcon, this.nodes.footerText);
    this.nodes.footer.addEventListener('click', () => moreInfo(this, 'update.home_assistant_core_update'));

    card.append(head, body, this.nodes.footer);
    this.root.replaceChildren(style, card, this.buildSheet());
    this.applyAppearance();
  }

  /** The settings sheet, as on the coffee card: which columns the card shows. Saved in this browser. */
  private buildSheet() {
    const sheet = el('dialog', 'sheet light') as HTMLDialogElement;
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Maintenance settings');
    const header = el('div', 'sheet-header');
    header.append(el('h3', '', 'Maintenance'), button('Close settings', 'mdi:close', () => sheet.close()));
    sheet.append(header);
    const rows = el('div', 'sheet-rows');
    const fixed = el('div', 'sheet-row fixed');
    const fixedText = el('span', 'sheet-text');
    fixedText.append(el('span', 'sheet-title', 'Needs attention'), el('span', 'sheet-sub', 'Always shown'));
    fixed.append(fixedText);
    rows.append(fixed);
    for (const [key, label, sub] of [['soon', 'Coming up', 'Parts running low, updates, low batteries'], ['fine', 'All good', 'Everything else that is being watched']] as const) {
      const row = el('label', 'sheet-row');
      const text = el('span', 'sheet-text');
      text.append(el('span', 'sheet-title', label), el('span', 'sheet-sub', sub));
      const toggle = el('button', 'toggle') as HTMLButtonElement;
      toggle.type = 'button';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', label);
      toggle.append(el('span', 'knob'));
      toggle.addEventListener('click', () => {
        this.prefs = { ...this.prefs, [key]: this.shows(key) ? '0' : '1' };
        savePrefs(PREFS, this.prefs);
        this.update();
      });
      this.nodes[`${key}Switch`] = toggle;
      row.append(text, toggle);
      rows.append(row);
    }
    // Only meaningful while Coming up has no column: then its items can sit under Needs attention instead.
    const stackRow = el('label', 'sheet-row sub');
    const stackText = el('span', 'sheet-text');
    this.nodes.stackSub = el('span', 'sheet-sub');
    stackText.append(el('span', 'sheet-title', 'Coming up under Needs attention'), this.nodes.stackSub);
    const stack = el('button', 'toggle') as HTMLButtonElement;
    stack.type = 'button';
    stack.setAttribute('role', 'switch');
    stack.setAttribute('aria-label', 'Coming up under Needs attention');
    stack.append(el('span', 'knob'));
    stack.addEventListener('click', () => {
      if (this.shows('soon')) return;
      this.prefs = { ...this.prefs, stack: this.prefs.stack === '1' ? '0' : '1' };
      savePrefs(PREFS, this.prefs);
      this.update();
    });
    this.nodes.stackSwitch = stack;
    this.nodes.stackRow = stackRow;
    stackRow.append(stackText, stack);
    // Right after the Coming up row, which it belongs to.
    rows.insertBefore(stackRow, rows.children[2] ?? null);
    // Pills: a button that puts a checkbox on every row, to pick which ones also show in Happening now.
    const pillRow = el('div', 'sheet-row');
    const pillText = el('span', 'sheet-text');
    pillText.append(el('span', 'sheet-title', 'Pills in Happening now'), el('span', 'sheet-sub', 'Pick the rows that also show there while they need attention'));
    const choose = el('button', 'action') as HTMLButtonElement;
    choose.type = 'button';
    choose.textContent = 'Choose';
    choose.addEventListener('click', () => { sheet.close(); this.startPicking(); });
    pillRow.append(pillText, choose);
    rows.append(pillRow);
    sheet.append(rows, el('p', 'sheet-note', 'One column makes a small card, all three a full-width strip. Columns are saved in this browser; pills for your Home Assistant user, on every device.'));
    // A click on the backdrop closes the sheet.
    sheet.addEventListener('click', e => {
      if (e.target !== sheet) return;
      const r = sheet.getBoundingClientRect();
      const m = e as MouseEvent;
      if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) sheet.close();
    });
    return sheet;
  }

  private openSettings() { this.update(); this.sheet?.showModal(); }

  /** Checkboxes on every row, ticked for what is picked now (each task's own `pill` until picks were saved). */
  private startPicking() {
    if (!this.data) return;
    this.picking = new Set(this.items().filter(i => picked(i.id, !!i.pill)).map(i => i.id));
    this.pickError = '';
    this.update();
  }

  private async savePicks() {
    if (!this.picking || !this.data || this.pickSaving) return;
    // Rows that aren't on the card right now (a bin whose pickup has passed) keep what they had.
    const shown = new Set(this.items().map(i => i.id));
    const before = pillPicks() ?? (this.config.tasks ?? []).filter(t => t.pill).map(t => t.next ?? t.last_done ?? '');
    const keep = before.filter(id => id && !shown.has(id));
    this.pickSaving = true;
    this.pickError = '';
    this.update();
    try {
      await savePillPicks(this.data, [...this.picking, ...keep]);
      this.picking = undefined;
    } catch {
      this.pickError = "Couldn't save. Try again";
    }
    this.pickSaving = false;
    this.update();
  }

  private excluded(id: string) {
    return (this.config.exclude ?? []).some(p => (p.endsWith('*') ? id.startsWith(p.slice(0, -1)) : id === p));
  }

  /** Sorts entity ids into the kinds the card shows. Uses only the ids (no state reads), redone when entities come or go. */
  private discover() {
    const states = this.data!.states;
    const all = Object.keys(states);
    if (all.length === this.idsFor) return;
    this.idsFor = all.length;
    const include = new Set(this.config.include ?? []);
    const ids = { parts: [] as string[], batteries: [] as string[], problems: [] as string[], updates: [] as string[], cleaning: [] as string[], buttons: [] as string[], tanks: [] as string[], flags: [] as string[] };
    for (const id of all) {
      if (this.excluded(id)) continue;
      if (id.startsWith('update.')) ids.updates.push(id);
      else if (BATTERY.test(id)) ids.batteries.push(id);
      else if (CLEANING.test(id)) ids.cleaning.push(id);
      else if (TANK_STATUS.test(id)) ids.tanks.push(id);
      else if (TANK_FLAG.test(id)) ids.flags.push(id);
      else if (id.startsWith('sensor.') && (include.has(id) || (PART.test(id) && !PART_SKIP.test(id)))) ids.parts.push(id);
      else if (id.startsWith('binary_sensor.') && (include.has(id) || PROBLEM.test(id))) ids.problems.push(id);
      else if (id.startsWith('button.') && (RESET.test(id) || CLEAN_BUTTON.test(id)) && !/factory_reset|daylight/.test(id)) ids.buttons.push(id);
    }
    this.ids = ids;
  }

  private device(id: string) {
    const reg = this.data?.entities?.[id];
    const dev = reg?.device_id ? this.data?.devices?.[reg.device_id] : undefined;
    const area = (dev?.area_id || reg?.area_id) ? this.data?.areas?.[reg?.area_id || dev.area_id]?.name : undefined;
    return { name: (dev?.name_by_user || dev?.name || '') as string, original: (dev?.name || '') as string, area: area as string | undefined };
  }

  /** The part's own name: the friendly name without the device's name in front. */
  private partName(e: Entity, dev: { name: string; original: string }) {
    let n = String(e.attributes.friendly_name ?? e.entity_id.split('.')[1].replace(/_/g, ' '));
    for (const prefix of [dev.name, dev.original]) if (prefix && n.toLowerCase().startsWith(prefix.toLowerCase() + ' ')) { n = n.slice(prefix.length + 1); break; }
    return sentence(n.replace(/\s+(level|left|remaining|life)$/i, ''));
  }

  /** The integration's button that tells it a part was replaced: button.<device>_reset_<part> for sensor.<device>_<part>… */
  private resetFor(sensor: string) {
    const object = sensor.split('.')[1];
    let best: string | undefined, len = 0;
    for (const b of this.ids.buttons) {
      const m = RESET.exec(b);
      if (!m) continue;
      const [, dev, part] = m;
      if (object.startsWith(`${dev}_${part}`) && part.length > len && this.s(b)?.state !== 'unavailable') { best = b; len = part.length; }
    }
    return best;
  }

  /**
   * A task due on the date an entity gives (a bin's next pickup): under Needs attention from `attention_days` before it
   * until the day is over, Coming up the day(s) before that. There is nothing to tap; once the day has passed it is
   * left out until the entity has its next date.
   */
  private dateTask(t: MaintenanceTask): Item | undefined {
    const e = this.s(t.next!);
    const date = entityDate(e);
    const icon = t.icon ?? 'mdi:trash-can-outline';
    const word = t.next_label ?? 'Due';
    if (!date) return { id: t.next!, pill: !!t.pill, kind: 'task', severity: 'ok', icon, title: t.name, device: t.device ?? '', detail: e ? 'No date yet' : 'Unavailable' };
    const now = new Date();
    const d = Math.round((date.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
    if (d < 0) return undefined;
    const att = t.attention_days ?? 0;
    const severity: Severity = d <= att ? 'urgent' : d <= att + (t.soon_days ?? 1) ? 'soon' : 'ok';
    const locale = this.data?.locale?.language || undefined;
    const weekday = date.toLocaleDateString(locale, { weekday: 'long' });
    const when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : d < 7 ? weekday : d === 7 ? `next ${weekday}` : `in ${d} days`;
    return { id: t.next!, pill: !!t.pill, kind: 'task', severity, icon, title: t.name, device: t.device ?? '', detail: `${word} ${when}`, valueText: `${d} d`, due: d };
  }

  private items(): Item[] {
    const c = this.config;
    const urgentAt = c.urgent_at ?? 10, soonAt = c.soon_at ?? 25;
    const out: Item[] = [];

    for (const id of this.ids.parts) {
      const e = this.s(id);
      let v = num(e);
      if (!e || v === undefined || e.attributes.unit_of_measurement !== '%') continue;
      const object = id.split('.')[1];
      const dev = this.device(id);
      // Dishwasher salt (Home Connect): not a percentage but a step, 3 full … 1 empty, as on the dishwasher card.
      if (/_salt_level$/.test(object) && v <= 3) {
        const step = Math.round(v);
        const severity: Severity = step >= 3 ? 'ok' : step === 2 ? 'soon' : 'urgent';
        out.push({
          id, kind: 'part', severity, title: this.partName(e, dev), device: dev.name || dev.area || '', icon: 'mdi:shaker-outline',
          level: step >= 3 ? 100 : step === 2 ? 50 : 4, valueText: step >= 3 ? 'Full' : step === 2 ? 'Low' : 'Empty',
          detail: severity === 'urgent' ? 'Refill now' : severity === 'soon' ? 'Refill soon' : '',
        });
        continue;
      }
      // Rinse aid: the helper an automation stores after each cycle wins, as on the dishwasher card (the live sensor reads 100% during a run).
      if (/_rinse_aid_level$/.test(object)) {
        const stored = num(this.s(`input_number.${object.replace(/_rinse_aid_level$/, '')}_rinse_aid_stored`));
        if (stored !== undefined) v = stored;
      }
      const severity: Severity = v <= urgentAt ? 'urgent' : v <= soonAt ? 'soon' : 'ok';
      const hours = num(this.s(id.replace(/_left$/, '_time_left')));
      const ink = /_ink$|toner/.test(object);
      const refill = /salt|rinse_aid|twindos|detergent|_ink$|toner/.test(object);
      let detail = hours !== undefined && /_left$/.test(object) ? duration(hours) : '';
      if (severity === 'urgent') detail = v <= 0 ? (refill ? 'Empty' : 'Worn out') : (refill ? (ink ? 'Almost empty' : 'Refill soon') : 'Replace soon');
      const reset = this.resetFor(id);
      out.push({
        id, kind: 'part', severity, level: v, detail,
        title: this.partName(e, dev), device: dev.name || dev.area || '',
        icon: ICONS.find(([r]) => r.test(object))?.[1] ?? 'mdi:cog-outline',
        tint: ink ? INK[Object.keys(INK).find(k => object.includes(k)) ?? ''] : undefined,
        action: reset && severity !== 'ok' ? { label: 'Replaced', domain: 'button', service: 'press', entity: reset } : undefined,
      });
    }

    if (c.batteries !== false) {
      const bUrgent = c.battery_urgent_at ?? 15, bSoon = c.battery_soon_at ?? 30;
      for (const id of this.ids.batteries) {
        const e = this.s(id);
        const v = num(e);
        if (!e || v === undefined || (e.attributes.device_class !== 'battery' && e.attributes.unit_of_measurement !== '%')) continue;
        const dev = this.device(id);
        const name = String(e.attributes.friendly_name ?? '').replace(/\s*battery(\s+level)?$/i, '') || dev.name;
        const severity: Severity = v <= bUrgent ? 'urgent' : v <= bSoon ? 'soon' : 'ok';
        out.push({
          id, kind: 'battery', severity, level: v, icon: batteryIcon(v),
          title: name, device: dev.area ?? '',
          detail: severity === 'urgent' ? 'Replace the battery' : severity === 'soon' ? 'Battery low' : '',
        });
      }
    }

    // Station tanks, decided as the MOVA automations do.
    const flagId = c.dirty_tank_flag ?? this.ids.flags[0];
    const flag = this.s(flagId);
    const tankPrefixes: string[] = [];
    for (const id of this.ids.tanks) {
      const status = this.s(id);
      const prefix = TANK_STATUS.exec(id)![1];
      if (!status || !flag) continue;
      tankPrefixes.push(prefix);
      const dev = this.device(id);
      const inStation = status.state === 'installed';
      const needs = flag.state === 'on' && inStation;
      out.push({
        id: needs ? flagId! : id, kind: 'tank', severity: needs ? 'urgent' : 'ok', icon: needs ? 'mdi:water-alert' : 'mdi:water-outline',
        title: 'Dirty water tank', device: dev.name,
        detail: needs ? 'Empty it' : !inStation ? 'Out of the station' : 'Emptied',
      });
      const low = this.s(`sensor.${prefix}_low_water_warning`);
      if (low && !['unknown', 'unavailable'].includes(low.state)) {
        const warn = low.state !== 'no_warning';
        out.push({
          id: low.entity_id, kind: 'tank', severity: warn ? 'urgent' : 'ok', icon: 'mdi:cup-water',
          title: 'Clean water tank', device: dev.name, detail: warn ? `Refill · ${sentence(low.state.replace(/_/g, ' '))}` : 'Enough water',
        });
      }
    }

    for (const id of this.ids.problems) {
      const e = this.s(id);
      if (!e || e.state !== 'on' || (e.attributes.device_class && e.attributes.device_class !== 'problem')) continue;
      const dev = this.device(id);
      const code = e.attributes.code ?? e.attributes.description ?? e.attributes.error;
      if (code && TANK_CODE.test(String(code)) && tankPrefixes.some(p => id.startsWith(`binary_sensor.${p}_`))) continue;
      const part = this.partName(e, dev);
      const generic = /^(problem|maintenance|fault|error)$/i.test(part);
      // "Dock needs a look" when the integration says where; otherwise the device's own name.
      const title = generic ? (e.attributes.type ? `${sentence(String(e.attributes.type))} needs a look` : `${dev.name || 'Device'} needs a look`) : part;
      out.push({
        id, kind: 'problem', severity: 'urgent', icon: 'mdi:alert-circle-outline', title,
        device: generic && !e.attributes.type ? dev.area ?? '' : dev.name,
        detail: code ? sentence(String(code).replace(/_/g, ' ')) : 'Reported a problem',
      });
    }

    if (c.updates !== false) {
      for (const id of this.ids.updates) {
        const e = this.s(id);
        if (!e || e.state !== 'on' || e.attributes.skipped_version === e.attributes.latest_version) continue;
        const dev = this.device(id);
        const a = e.attributes;
        const installing = a.in_progress === true || typeof a.in_progress === 'number';
        const pct = typeof a.update_percentage === 'number' ? a.update_percentage : typeof a.in_progress === 'number' ? a.in_progress : undefined;
        const installable = ((a.supported_features ?? 0) & 1) === 1;
        out.push({
          id, kind: 'update', severity: 'soon', icon: installing ? 'mdi:progress-download' : 'mdi:package-up',
          title: a.title || this.partName(e, dev), device: a.title ? '' : dev.name,
          detail: installing ? (pct !== undefined ? `Installing · ${Math.round(pct)}%` : 'Installing…') : `${a.installed_version ?? '?'} → ${a.latest_version ?? '?'}`,
          progress: installing ? pct ?? 0 : undefined,
          action: installable && !installing ? { label: 'Update', domain: 'update', service: 'install', entity: id } : undefined,
        });
      }
    }

    // Your own tasks: due so many days after the day they were last done, or on the date an entity gives.
    for (const t of c.tasks ?? []) {
      if (!t.name) continue;
      if (t.next) { const item = this.dateTask(t); if (item) out.push(item); continue; }
      const last = t.last_done;
      const e = last ? this.s(last) : undefined;
      if (!last || !e) continue;
      const every = t.every_days ?? 7;
      // Paused: the countdown stands where it was when the pause began (or at the day it was done, if done since).
      const pausing = !!t.paused && this.s(t.paused)?.state === 'on';
      const pausedAt = pausing ? taskDue(this.s(t.paused_since ?? '')?.state ?? '', 0)?.due : undefined;
      const doneAt = taskDue(e.state, 0)?.due;
      const ref = pausing ? new Date(Math.max(pausedAt?.getTime() ?? Date.now(), doneAt?.getTime() ?? 0)) : undefined;
      const due = taskDue(e.state, every, ref);
      // Done records the day, ends the task's mode and switches off what it names (the coffee machine after its maintenance).
      const also: Call[] = [
        ...(t.mode ? [{ domain: 'input_boolean', service: 'turn_off', entity: t.mode }] : []),
        ...(t.turn_off ? [{ domain: 'homeassistant', service: 'turn_off', entity: t.turn_off }] : []),
      ];
      const done: Action = { label: t.done_label ?? 'Done', domain: 'input_datetime', service: 'set_datetime', entity: last, data: () => ({ timestamp: Math.floor(Date.now() / 1000) }), also };
      // The mode: its button sits before Done while it is off; while it is on the row waits under Keep in mind, buttons showing.
      const modeLabel = t.mode_label ?? 'Maintenance mode';
      const moding = !!t.mode && this.s(t.mode)?.state === 'on';
      const modeButton: Action | undefined = t.mode && this.s(t.mode) && !moding
        ? { label: modeLabel, domain: 'input_boolean', service: 'turn_on', entity: t.mode, first: t.turn_on ? [{ domain: 'homeassistant', service: 'turn_on', entity: t.turn_on }] : [] }
        : undefined;
      const modeLine = `${modeLabel} on`;
      // A task done in a mode can only be finished in it: Done shows once the mode is on, the mode button before that.
      const finish = t.mode && !moding ? undefined : done;
      if (!due) {
        out.push({ id: last, pill: !!t.pill, kind: 'task', severity: moding ? 'urgent' : 'soon', icon: moding ? 'mdi:wrench-clock' : t.icon ?? 'mdi:calendar-check-outline', title: t.name, device: t.device ?? '', detail: moding ? modeLine : 'Not done yet', action: finish, extra: modeButton, active: moding });
        continue;
      }
      const d = due.days;
      // A seasonal task is a must only in season; out of it, once due, it waits under Keep in mind.
      const inSeason = !t.season || this.s(t.season)?.state !== 'off';
      const due_: Severity = d <= 0 ? (inSeason ? 'urgent' : 'mind') : d <= (t.soon_days ?? 1) && inSeason ? 'soon' : 'ok';
      // In maintenance mode it stays under Needs attention until Done; paused, it waits under Keep in mind.
      const severity: Severity = moding ? 'urgent' : pausing ? 'mind' : due_;
      const locale = this.data?.locale?.language || undefined;
      const weekday = due.due.toLocaleDateString(locale, { weekday: 'long' });
      let detail = d < -1 ? `${-d} days overdue` : d === -1 ? 'Overdue since yesterday' : d === 0 ? 'Due today' : d === 1 ? 'Due tomorrow' : d < 7 ? `Due ${weekday}` : d === 7 ? `Due next ${weekday}` : `Due in ${d} days`;
      if (t.lasts) {
        // Parts that last different times (ticks 21 days, fleas 30): which ran out, and until when the rest holds.
        const parts = Object.entries(t.lasts).map(([part, n]) => ({ part, left: d + (n - every), until: new Date(due.due.getTime() + (n - every) * 86400000) }));
        const out_ = parts.filter(x => x.left <= 0).map(x => x.part);
        const held = parts.filter(x => x.left > 0).sort((a, b) => a.left - b.left);
        const date = (x: Date) => x.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
        const ran = out_.length ? `${out_.join(' and ')} ran out` : '';
        const holds = held.length ? `${held.map(x => x.part).join(' and ')} until ${date(held[0].until)}` : '';
        detail = d > 0 ? `Protected until ${date(due.due)}` : [ran, holds].filter(Boolean).join(' · ');
        detail = detail.charAt(0).toUpperCase() + detail.slice(1);
      }
      // Waiting: say why and show it. Rain beats cold, since it is the one that changes by the hour.
      let icon_ = t.icon ?? 'mdi:calendar-check-outline';
      if (moding) {
        detail = [modeLine, detail].join(' · ');
        icon_ = 'mdi:wrench-clock';
      } else if (pausing) {
        // The days it had left when the pause began, counting again once it ends.
        detail = `${t.paused_label ?? 'Paused'} · ${d > 0 ? `${d} ${d === 1 ? 'day' : 'days'} left once used again` : 'due once used again'}`;
      } else if (severity === 'mind') {
        const raining = !!t.rain && this.s(t.rain)?.state === 'on';
        detail = [detail, raining ? 'Rain coming' : (t.off_season ?? 'Out of season')].filter(Boolean).join(' · ');
        icon_ = raining ? (t.rain_icon ?? 'mdi:weather-rainy') : (t.off_icon ?? icon_);
      }
      out.push({
        id: last, pill: !!t.pill, kind: 'task', severity, icon: icon_, title: t.name,
        device: t.device ?? `Every ${every === 7 ? 'week' : every === 1 ? 'day' : `${every} days`}`, detail,
        // How much of the interval is left, as a bar: full the day it was done, empty the day it is due.
        // Once due the bar is gone: the line says it, and the words get the room.
        level: d > 0 ? Math.min(100, (d / every) * 100) : undefined, valueText: `${d} d`, due: d,
        // Done is always there (once a task's mode is on): done early, the next one is counted from that day too.
        action: finish, extra: modeButton, active: moding,
      });
    }

    const days = c.clean_days ?? 14;
    for (const id of this.ids.cleaning) {
      const e = this.s(id);
      const t = new Date(e?.state ?? '').getTime();
      if (!e || !Number.isFinite(t)) continue;
      const age = (Date.now() - t) / 86400000;
      const dev = this.device(id);
      const prefix = id.split('.')[1].replace(/_last_cleaning(_time)?$/, '');
      const button = this.ids.buttons.find(b => CLEAN_BUTTON.exec(b)?.[1] === prefix);
      const severity: Severity = age > days * 2 ? 'urgent' : age > days ? 'soon' : 'ok';
      out.push({
        id, kind: 'clean', severity, icon: /espresso|coffee/.test(id) ? 'mdi:coffee-maker-outline' : 'mdi:spray-bottle',
        title: button && /backflush/.test(button) ? 'Backflush' : 'Cleaning', device: dev.name,
        detail: `Last ${daysAgo(t)}`, level: Math.max(0, Math.min(100, 100 - (age / days) * 100)),
        action: button && severity !== 'ok' ? { label: /backflush/.test(button) ? 'Start' : 'Clean', domain: 'button', service: 'press', entity: button } : undefined,
      });
    }

    // Two of the same part (a pre-filter in each humidifier): tell them apart by room.
    const seen = new Map<string, number>();
    for (const i of out) { i.area = this.device(i.id).area; const k = `${i.title}|${i.device}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
    for (const i of out) if ((seen.get(`${i.title}|${i.device}`) ?? 0) > 1 && i.area && i.device !== i.area) i.device = i.device ? `${i.device}, ${i.area}` : i.area;

    // Your own tasks first in each column (they are what you set up to see), then the rest by how little is left.
    const mine = (i: Item) => (i.kind === 'task' ? 0 : 1);
    // Within a column: your own tasks first, the most due of them first; then the rest by how full they are.
    const byDue = (a: Item, b: Item) => (a.due ?? Infinity) - (b.due ?? Infinity);
    return out.sort((a, b) => RANK[a.severity] - RANK[b.severity] || mine(a) - mine(b) || byDue(a, b) || (a.level ?? -1) - (b.level ?? -1) || a.title.localeCompare(b.title));
  }

  /** Actions ask once more before they run: the first tap arms the button ("Confirm"), the second within 4 s runs it. */
  private async act(item: Item) {
    const a = item.action;
    if (!a || !this.data || this.busy.has(item.id) || this.starting.has(item.id)) return;
    if (this.armed !== item.id) {
      this.armed = item.id;
      if (this.armTimer) clearTimeout(this.armTimer);
      this.armTimer = setTimeout(() => { this.armed = undefined; this.update(); }, ARM_MS);
      this.update();
      return;
    }
    this.armed = undefined;
    if (this.armTimer) clearTimeout(this.armTimer);
    this.busy.add(item.id);
    this.update();
    let sent = false;
    try {
      await this.data.callService(a.domain, a.service, { entity_id: a.entity, ...(a.data?.() ?? {}) });
      sent = true;
      for (const c of a.also ?? []) await this.data.callService(c.domain, c.service, { entity_id: c.entity });
    }
    catch (err) { this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: `${item.title}: ${(err as Error)?.message ?? 'could not run'}` }, bubbles: true, composed: true })); }
    // An update can take a while to report that it is installing: until it does (or a minute passes), the button stays
    // "Starting…" and can't be pressed again. A failed call frees it at once.
    if (sent && item.kind === 'update') {
      this.starting.set(item.id, Date.now() + START_MS);
      setTimeout(() => this.update(), START_MS + 50);
    }
    this.busy.delete(item.id);
    if (!sent || item.kind === 'update') { this.update(); return; }
    this.busy.add(item.id);
    setTimeout(() => { this.busy.delete(item.id); this.update(); }, 1500);
  }

  /** The second button (a mode's): one tap, since starting a mode does nothing that can't be undone by Done. */
  private async actExtra(item: Item) {
    const a = item.extra;
    if (!a || !this.data || this.busy.has(`${item.id}|extra`)) return;
    this.busy.add(`${item.id}|extra`);
    this.update();
    try {
      // The machine first: its switch goes out at once, the mode right behind it, both answered together.
      const first = (a.first ?? []).map((c) => this.data!.callService(c.domain, c.service, { entity_id: c.entity }));
      await Promise.all([...first, this.data.callService(a.domain, a.service, { entity_id: a.entity })]);
      for (const c of a.also ?? []) await this.data.callService(c.domain, c.service, { entity_id: c.entity });
    }
    catch (err) { this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: `${item.title}: ${(err as Error)?.message ?? 'could not run'}` }, bubbles: true, composed: true })); }
    this.busy.delete(`${item.id}|extra`);
    this.update();
  }

  // ---------- Motion helpers ----------

  private get moving() { return this.painted && this.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches; }

  /** Sets a text with a crossfade: the old words blur out, the new ones rise in. `morph` also eases the element's width to the new text's. */
  private swap(e: HTMLElement, text: string, morph?: HTMLElement) {
    const target = this.next.get(e) ?? e.textContent ?? '';
    if (target === text) return;
    if (!this.moving || !e.isConnected || (e.closest('[hidden]') !== null)) { this.next.delete(e); e.textContent = text; return; }
    this.next.set(e, text);
    for (const a of e.getAnimations()) a.cancel();
    const out = e.animate([{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(3px)', transform: 'translateY(-2px)' }], { duration: 110, easing: 'ease-in', fill: 'forwards' });
    out.onfinish = () => {
      const from = morph?.getBoundingClientRect().width;
      e.textContent = this.next.get(e) ?? text;
      this.next.delete(e);
      out.cancel();
      e.animate([{ opacity: 0, filter: 'blur(3px)', transform: 'translateY(3px)' }, { opacity: 1, filter: 'blur(0)', transform: 'none' }], { duration: 240, easing: EASE });
      if (morph && from) {
        const to = morph.getBoundingClientRect().width;
        if (Math.abs(to - from) > 1) morph.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 260, easing: EASE });
      }
    };
  }

  /**
   * A plain crossfade for numbers that tick (an install's percentage): the old value fades out on top while the new one
   * fades in beneath it, in the same place. Nothing blurs or moves, and the number is never gone.
   */
  private fade(e: HTMLElement, text: string) {
    if ((this.values.get(e) ?? '') === text) return;
    const old = this.values.get(e) ?? '';
    this.values.set(e, text);
    if (!text) { e.replaceChildren(); return; }
    const now = el('span', 'now', text);
    if (!this.moving || !old || e.closest('[hidden]')) { e.replaceChildren(now); return; }
    const ghost = el('span', 'ghost', old);
    ghost.setAttribute('aria-hidden', 'true');
    e.replaceChildren(now, ghost);
    now.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease' });
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 360, easing: 'ease' }).onfinish = () => ghost.remove();
  }

  /** Changes an icon with a small spring: the old one shrinks away, the new one pops in. */
  private swapIcon(holder: HTMLElement, name: string) {
    const glyph = holder.querySelector('ha-icon');
    if (!glyph || (this.next.get(holder) ?? glyph.getAttribute('icon')) === name) return;
    if (!this.moving) { glyph.setAttribute('icon', name); return; }
    this.next.set(holder, name);
    for (const a of glyph.getAnimations()) a.cancel();
    const out = glyph.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.5) rotate(-20deg)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' });
    out.onfinish = () => {
      glyph.setAttribute('icon', this.next.get(holder) ?? name);
      this.next.delete(holder);
      out.cancel();
      glyph.animate([{ opacity: 0, transform: 'scale(.5) rotate(20deg)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: SPRING });
    };
  }

  /** Shows or hides a piece of a row (the meter, the action): it fades and its width opens or closes, so the text beside it glides. */
  private reveal(e: HTMLElement, on: boolean) {
    const shown = !e.hidden && !this.hiding.has(e);
    if (on === shown) return;
    // Cancelling rejects an animation's `finished`; nothing waits on it here.
    for (const a of e.getAnimations()) { a.finished.catch(() => {}); a.cancel(); }
    this.hiding.delete(e);
    if (!this.moving || !e.isConnected) { e.hidden = !on; return; }
    if (on) {
      e.hidden = false;
      const w = e.getBoundingClientRect().width;
      e.animate([{ opacity: 0, width: '0px', transform: 'scale(.85)' }, { opacity: 1, width: `${w}px`, transform: 'none' }], { duration: 320, easing: EASE });
    } else {
      this.hiding.add(e);
      const w = e.getBoundingClientRect().width;
      const a = e.animate([{ opacity: 1, width: `${w}px`, transform: 'none' }, { opacity: 0, width: '0px', transform: 'scale(.85)' }], { duration: 220, easing: 'ease-in' });
      a.onfinish = () => { this.hiding.delete(e); e.hidden = true; };
    }
  }

  /** A count that changed gives a little hop. */
  private bump(e: HTMLElement, text: string) {
    if (e.textContent === text) return;
    const had = e.textContent !== '';
    e.textContent = text;
    if (had && text && this.moving) e.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 360, easing: SPRING });
  }

  /**
   * Keeps a list's rows and patches them in place, so only what changed moves: a new row slides open, a gone row folds
   * shut, rows that change place glide there (FLIP). With nothing changed nothing in the list is touched.
   */
  private reconcile(list: HTMLElement, entries: Entry[]) {
    const moving = this.moving;
    const current = [...list.children] as HTMLElement[];
    const byId = new Map(current.map(li => [li.dataset.id!, li]));
    const before = moving ? new Map(current.filter(li => !li.dataset.leaving).map(li => [li, li.getBoundingClientRect().top])) : undefined;
    const used = new Set<HTMLElement>();
    const fresh: HTMLElement[] = [];
    let anchor: ChildNode | null = list.firstChild;
    for (const entry of entries) {
      let li = byId.get(entry.id);
      if (li?.dataset.leaving) { for (const a of li.getAnimations()) a.cancel(); delete li.dataset.leaving; li.style.removeProperty('overflow'); }
      if (!li) { li = entry.build(); li.dataset.id = entry.id; fresh.push(li); }
      entry.patch(li);
      used.add(li);
      // Leaving rows stay where they are while they fold; skip past them.
      while (anchor && anchor !== li && (anchor as HTMLElement).dataset?.leaving) anchor = anchor.nextSibling;
      if (anchor !== li) list.insertBefore(li, anchor);
      else anchor = anchor.nextSibling;
    }
    for (const li of current) {
      if (used.has(li) || li.dataset.leaving) continue;
      if (!moving) { li.remove(); continue; }
      li.dataset.leaving = '1';
      const h = li.getBoundingClientRect().height;
      li.style.overflow = 'hidden';
      li.style.pointerEvents = 'none';
      const a = li.animate([
        { opacity: 1, height: `${h}px`, marginBottom: '0px', transform: 'none' },
        { opacity: 0, height: '0px', paddingTop: '0px', paddingBottom: '0px', marginBottom: `-${LIST_GAP}px`, transform: 'scale(.96)' },
      ], { duration: 280, easing: EASE });
      a.onfinish = () => li.remove();
    }
    if (!moving) return;
    fresh.forEach((li, i) => {
      const h = li.getBoundingClientRect().height;
      const cs = getComputedStyle(li);
      li.animate([
        { opacity: 0, height: '0px', paddingTop: '0px', paddingBottom: '0px', marginBottom: `-${LIST_GAP}px`, transform: 'translateY(-6px) scale(.97)' },
        { opacity: 1, height: `${h}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginBottom: '0px', transform: 'none' },
      ], { duration: 360, delay: Math.min(i, 8) * 30, easing: EASE, fill: 'backwards' });
    });
    for (const [li, top] of before!) {
      if (!used.has(li) || fresh.includes(li)) continue;
      const dy = top - li.getBoundingClientRect().top;
      if (Math.abs(dy) > 2 && !li.getAnimations().length) li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 320, easing: EASE });
    }
  }

  // ---------- Rows ----------

  private buildRow() {
    const li = el('li', 'item');
    const main = el('button', 'item-main') as HTMLButtonElement;
    main.type = 'button';
    main.addEventListener('click', () => {
      const it = this.rows.get(li)?.item;
      if (!it) return;
      // Picking pills: a tap ticks the row instead of opening it.
      if (this.picking) { if (!this.picking.delete(it.id)) this.picking.add(it.id); this.update(); return; }
      moreInfo(this, it.id);
    });
    const pick = el('span', 'pick');
    pick.append(icon('mdi:check'));
    pick.hidden = true;
    const glyphBox = el('span', 'item-icon');
    glyphBox.append(icon('mdi:cog-outline'));
    const text = el('span', 'item-text');
    const title = el('span', 'item-title');
    // The second line in two parts, so a percentage that ticks up (an install) changes on its own while the words stay.
    const sub = el('span', 'item-sub');
    const subStem = el('span', 'sub-stem');
    const subNum = el('span', 'sub-num');
    sub.append(subStem, subNum);
    text.append(title, sub);
    const meter = el('span', 'meter');
    const bar = el('span', 'bar');
    const fill = el('span', 'fill');
    bar.append(fill);
    const value = el('span', 'value');
    meter.append(bar, value);
    main.append(pick, glyphBox, text, meter);
    const action = el('button', 'action') as HTMLButtonElement;
    action.type = 'button';
    const label = el('span', 'action-label');
    action.append(label);
    action.addEventListener('click', () => { const it = this.rows.get(li)?.item; if (it) void this.act(it); });
    const extra = el('button', 'action extra') as HTMLButtonElement;
    extra.type = 'button';
    const extraLabel = el('span', 'action-label');
    extra.append(extraLabel);
    extra.addEventListener('click', () => { const it = this.rows.get(li)?.item; if (it) void this.actExtra(it); });
    li.append(main, extra, action);
    meter.hidden = action.hidden = extra.hidden = true;
    this.rows.set(li, { main, pick, glyph: glyphBox, title, sub, subStem, subNum, meter, fill, value, action, label, extra, extraLabel });
    return li;
  }

  private patchRow(li: HTMLElement, item: Item) {
    const r = this.rows.get(li)!;
    r.item = item;
    const cls = `item ${item.severity} kind-${item.kind}${item.active ? ' active' : ''}`;
    if (li.className !== cls) li.className = cls;
    // Picking pills: a checkbox before the icon, and the row is the checkbox.
    const on = !!this.picking?.has(item.id);
    if (r.pick.hidden !== !this.picking) r.pick.hidden = !this.picking;
    r.pick.classList.toggle('on', on);
    if (this.picking) { setAttr(r.main, 'role', 'checkbox'); setAttr(r.main, 'aria-checked', String(on)); }
    else if (r.main.hasAttribute('role')) { r.main.removeAttribute('role'); r.main.removeAttribute('aria-checked'); }
    this.swapIcon(r.glyph, item.icon);
    this.swap(r.title, item.title);
    const line = [item.device, item.detail].filter(Boolean).join(' · ');
    const tail = /^(.*\S)\s+(\d+%)$/.exec(line);
    this.swap(r.subStem, tail ? tail[1] : line);
    this.fade(r.subNum, tail ? tail[2] : '');

    // The meter: a level, or an install's progress (shimmering while it runs).
    const level = item.kind !== 'clean' ? item.level : undefined;
    const hasMeter = level !== undefined || item.progress !== undefined;
    const pct = item.progress !== undefined ? Math.max(4, item.progress) : Math.max(level! > 0 ? 6 : 0, Math.min(100, level ?? 0));
    if (hasMeter) {
      const w = `${pct}%`;
      if (r.fill.style.width !== w) r.fill.style.width = w;
      r.fill.classList.toggle('progress', item.progress !== undefined);
      const tint = item.tint ?? '';
      if (r.fill.style.background !== tint) r.fill.style.background = tint;
      if (r.value.hidden !== (item.progress !== undefined)) r.value.hidden = item.progress !== undefined;
      if (item.progress === undefined) this.swap(r.value, item.valueText ?? `${Math.round(level!)}%`);
    }
    this.reveal(r.meter, hasMeter);

    // The action: Update → Confirm → Starting… morphs in place; it folds away once the install is running.
    if (item.action) {
      const starting = this.starting.has(item.id);
      const busy = this.busy.has(item.id) || starting;
      const armed = this.armed === item.id;
      if (r.action.disabled !== busy) r.action.disabled = busy;
      r.action.classList.toggle('armed', armed);
      r.action.classList.toggle('waiting', starting);
      setAttr(r.action, 'aria-label', armed ? `Confirm: ${item.action.label} ${item.title}` : `${item.action.label}: ${item.title}`);
      this.swap(r.label, starting ? 'Starting…' : busy ? 'Sent' : armed ? 'Confirm' : item.action.label, r.action);
    }
    this.reveal(r.action, !!item.action && !this.picking);

    // The mode's button, before the action.
    if (item.extra) {
      const busy = this.busy.has(`${item.id}|extra`);
      if (r.extra.disabled !== busy) r.extra.disabled = busy;
      setAttr(r.extra, 'aria-label', `${item.extra.label}: ${item.title}`);
      // While it is being sent, say so: switching a machine on through its cloud can take a few seconds.
      this.swap(r.extraLabel, busy ? 'Starting…' : item.extra.label, r.extra);
    }
    this.reveal(r.extra, !!item.extra && !this.picking);
  }

  private itemEntry(item: Item): Entry { return { id: item.id, build: () => this.buildRow(), patch: li => this.patchRow(li, item) }; }

  /** A column with nothing in it keeps its place (the card's width depends on its columns), with a quiet line. */
  private quietEntry(text: string, glyph: string): Entry {
    return {
      id: `quiet:${text}`,
      build: () => {
        const li = el('li', 'item quiet');
        const ic = el('span', 'item-icon');
        ic.append(icon(glyph));
        li.append(ic, el('span', 'item-title', text));
        return li;
      },
      patch: () => {},
    };
  }

  /** The last entry of All good: shows the rest, or folds them away again. */
  private moreEntry(hiddenCount: number, open: boolean): Entry {
    return {
      id: 'more',
      build: () => {
        const li = el('li', 'item more');
        const b = el('button', 'item-main') as HTMLButtonElement;
        b.type = 'button';
        const ic = el('span', 'item-icon');
        ic.append(icon('mdi:chevron-down'));
        b.append(ic, el('span', 'item-title'));
        b.addEventListener('click', () => {
          this.prefs = { ...this.prefs, open: this.prefs.open === '1' ? '0' : '1' };
          savePrefs(PREFS, this.prefs);
          this.update();
        });
        li.append(b);
        return li;
      },
      patch: li => {
        setAttr(li.querySelector('.item-main')!, 'aria-expanded', String(open));
        li.querySelector('.item-icon')!.classList.toggle('flipped', open);
        this.swap(li.querySelector('.item-title') as HTMLElement, open ? 'Show less' : `Show ${hiddenCount} more`);
      },
    };
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    const n = this.nodes;
    this.discover();
    setText(n.name, this.config.name || 'Maintenance');
    const picking = !!this.picking;
    if (n.card.hasAttribute('data-picking') !== picking) n.card.toggleAttribute('data-picking', picking);
    if (n.pickBar.hidden !== !picking) n.pickBar.hidden = !picking;
    if (n.settings.hidden !== picking) n.settings.hidden = picking;
    setText(n.pickNote, this.pickError || (picking ? `${this.picking!.size} picked for Happening now` : ''));
    n.pickNote.classList.toggle('error', !!this.pickError);
    setText(n.pickSave, this.pickSaving ? 'Saving…' : 'Save');
    (n.pickSave as HTMLButtonElement).disabled = this.pickSaving;

    const showSoon = this.shows('soon'), showFine = this.shows('fine'), stacked = this.stacked();
    const size = String(1 + Number(showSoon) + Number(showFine));
    setAttr(this, 'data-size', size);
    setAttr(n.card, 'data-size', size);
    if (n.card.hasAttribute('data-stacked') !== stacked) n.card.toggleAttribute('data-stacked', stacked);
    for (const [key, on] of [['soon', showSoon], ['fine', showFine]] as const) {
      n[`${key}Switch`]?.classList.toggle('on', on);
      if (n[`${key}Switch`]) setAttr(n[`${key}Switch`], 'aria-checked', String(on));
    }
    // A column switched on fades in.
    for (const [section, on] of [[n.soonSection, showSoon || stacked], [n.fineSection, showFine]] as const) {
      if (section.hidden === !on) continue;
      section.hidden = !on;
      if (on && this.moving) section.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: EASE });
    }
    n.stackSwitch?.classList.toggle('on', stacked);
    if (n.stackSwitch) setAttr(n.stackSwitch, 'aria-checked', String(stacked));
    if (n.stackSwitch && n.stackSwitch.hasAttribute('disabled') !== showSoon) n.stackSwitch.toggleAttribute('disabled', showSoon);
    n.stackRow?.classList.toggle('disabled', showSoon);
    if (n.stackSub) setText(n.stackSub, showSoon ? 'When Coming up has no column of its own' : 'Keeps the card its size');

    // An update that started (installing), finished (no longer on) or never reported back within a minute frees its button.
    for (const [id, until] of this.starting) {
      const e = this.s(id);
      if (!e || e.state !== 'on' || e.attributes.in_progress === true || typeof e.attributes.in_progress === 'number' || Date.now() > until) this.starting.delete(id);
    }
    const items = this.items();
    const by = (sev: Severity) => items.filter(i => i.severity === sev);
    const urgent = by('urgent'), soon = by('soon'), mind = by('mind'), ok = by('ok');

    const worst: Severity | 'none' = urgent.length ? 'urgent' : soon.length ? 'soon' : mind.length ? 'mind' : items.length ? 'ok' : 'none';
    setAttr(n.card, 'data-state', worst);
    this.swap(n.statusText, worst === 'none' ? 'Nothing to watch yet'
      : worst === 'ok' ? `All good · ${ok.length} thing${ok.length === 1 ? '' : 's'} checked`
      : [urgent.length ? `${urgent.length} need${urgent.length === 1 ? 's' : ''} attention` : '', soon.length ? `${soon.length} coming up` : '', mind.length ? `${mind.length} to keep in mind` : ''].filter(Boolean).join(' · '));

    // Keep in mind shows only with something in it.
    if (n.mindSection.hidden !== !mind.length) {
      n.mindSection.hidden = !mind.length;
      if (mind.length && this.moving) n.mindSection.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: EASE });
    }
    this.bump(n.mindCount, mind.length ? String(mind.length) : '');
    this.reconcile(n.mindList, mind.map(i => this.itemEntry(i)));

    this.bump(n.urgentCount, urgent.length ? String(urgent.length) : '');
    this.reconcile(n.urgentList, urgent.length ? urgent.map(i => this.itemEntry(i)) : [this.quietEntry('Nothing needs attention', 'mdi:check')]);
    this.bump(n.soonCount, soon.length ? String(soon.length) : '');
    this.reconcile(n.soonList, soon.length ? soon.map(i => this.itemEntry(i)) : [this.quietEntry('Nothing coming up', 'mdi:check')]);

    // All good: as many rows as the longest column beside it (at least three), then a row that shows the rest.
    this.bump(n.fineCount, ok.length ? String(ok.length) : '');
    const first = (urgent.length || 1) + (stacked ? (soon.length || 1) + 1 : 0) + (mind.length ? mind.length + 1 : 0);
    const beside = Math.max(first, showSoon && !stacked ? soon.length || 1 : 0);
    const limit = Math.max(3, beside);
    const open = this.prefs.open === '1';
    const folds = !this.picking && ok.length > limit + 1;
    const shown = folds && !open ? ok.slice(0, limit) : ok;
    this.reconcile(n.fineList, ok.length
      ? [...shown.map(i => this.itemEntry(i)), ...(folds ? [this.moreEntry(ok.length - limit, open)] : [])]
      : [this.quietEntry('Nothing watched yet', 'mdi:eye-outline')]);

    // Home Assistant itself, as a quiet line at the bottom.
    const core = this.s('update.home_assistant_core_update');
    const os = this.s('update.home_assistant_operating_system_update');
    if (n.footer.hidden !== !core) n.footer.hidden = !core;
    if (core) {
      const v = core.attributes.installed_version;
      this.swap(n.footerText, [`Home Assistant ${v ?? ''}`.trim(), os?.attributes.installed_version ? `OS ${os.attributes.installed_version}` : '', core.state === 'on' ? `${core.attributes.latest_version} available` : 'up to date'].filter(Boolean).join(' · '));
    }
    if (!this.painted && this.isConnected) requestAnimationFrame(() => requestAnimationFrame(() => { this.painted = true; }));
  }
}

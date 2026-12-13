import { el, button, icon, connected, loadPrefs, savePrefs, setAttr, setChildren, setStyleProp, setText, throttle, moreInfo, type Hass } from './types';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import lightsCss from './room-lights.css' with { type: 'text' };

/** A typed custom property can transition, which a plain one can't: the brightness fill eases to its level through it.
 * The home card registers the same one; registering twice throws, so this is guarded. */
try { (CSS as any).registerProperty?.({ name: '--fw-level', syntax: '<percentage>', inherits: false, initialValue: '0%' }); } catch {}

/** One light (or switch) on the card, as the home card lists it. */
export interface RoomLight {
  /** light.… or switch.… */
  entity: string;
  /** Name on the row. Defaults to the entity's name, with the room's name taken off the front. */
  name?: string;
  /** Room id. */
  room: string;
  icon?: string;
}

export interface RoomLightsRoom { id: string; name: string; icon?: string }

/**
 * Set by the home card. The card shows every light Home Assistant has (see `allLights`); `lights` are the ones the
 * dashboard already knows, whose names, icons and rooms it keeps.
 */
export interface RoomLightsConfig {
  lights: RoomLight[];
  /** The rooms, in the room bar's order. */
  rooms: RoomLightsRoom[];
  /** Only this room's lights (a room page). */
  room?: string;
  /** Lights left out in Customise. */
  hidden?: string[];
  style?: 'signature' | 'glass';
}

/** The room of lights that are in no area. */
export const OTHER_ROOM = 'other';

/** A name that says light: "Mirror Light", "Floor lamp", "Deckenlicht", "Leuchte". */
const LIGHT_WORDS = /(^|[^a-z])(lights?|lamps?|licht|lampe|leuchte)($|[^a-z])/i;
/** An icon that says light. */
const LIGHT_ICONS = /^mdi:(lightbulb|lamp|ceiling-light|floor-lamp|desk-lamp|wall-sconce|led-strip|string-lights|track-light|vanity-light|outdoor-lamp|coach-lamp|chandelier)/;

/**
 * Every light in Home Assistant: `known` first (minus `hidden`), then every other light.… entity, in its entity's or its
 * device's area (else in Other). Left out, as on the rest of the dashboard: lights hidden in Home Assistant, a device's
 * own config or diagnostic lights (status LEDs and the like), and light groups, whose members are already listed.
 *
 * A switch counts as a light when its name or icon says so and it is the only switch on its device: a SwitchBot Fingerbot
 * pressing a wall switch, or a relay behind one. That leaves out switches that only mention a light among a device's
 * settings (a fan's display light, a vacuum's camera light).
 */
export function allLights(hass: Hass | undefined, known: RoomLight[], hidden: Set<string>): RoomLight[] {
  const reg = hass?.entities || {};
  const devices = hass?.devices || {};
  // A dashboard light given no room goes where Home Assistant has it, as the others do (else in Other): a light
  // without one had no room id, which broke the room names.
  const areaOf = (id: string) => reg[id]?.area_id || devices[reg[id]?.device_id]?.area_id || OTHER_ROOM;
  const out = known.filter((l) => !hidden.has(l.entity)).map((l) => (l.room ? l : { ...l, room: areaOf(l.entity) }));
  if (!hass) return out;
  const seen = new Set(known.map((l) => l.entity));
  // How many switches each device has.
  const switches = new Map<string, number>();
  for (const [id, r] of Object.entries<any>(reg)) if (id.startsWith('switch.') && r?.device_id) switches.set(r.device_id, (switches.get(r.device_id) ?? 0) + 1);
  for (const id of Object.keys(hass.states)) {
    const light = id.startsWith('light.');
    if ((!light && !id.startsWith('switch.')) || seen.has(id) || hidden.has(id)) continue;
    const r = reg[id];
    if (r && (r.hidden || r.hidden_by || r.disabled_by || r.entity_category)) continue;
    const a = hass.states[id].attributes;
    if (light && (Array.isArray(a.entity_id) || a.is_hue_group)) continue;
    const icon: string | undefined = r?.icon || a.icon || undefined;
    if (!light) {
      const says = LIGHT_WORDS.test(String(a.friendly_name ?? '')) || LIGHT_WORDS.test(id.slice(7)) || LIGHT_ICONS.test(icon ?? '');
      if (!says || (r?.device_id && (switches.get(r.device_id) ?? 0) > 1)) continue;
    }
    out.push({ entity: id, room: areaOf(id), icon: icon || (light ? undefined : 'mdi:lightbulb-outline') });
  }
  return out;
}

/**
 * The Home Assistant labels that hold a light against the automations. `keep_off` (set when a light is turned off on the card)
 * stops `script.lights_on_unless_kept_off` from turning it on. `keep_on` (set when it is turned on on the card) stops
 * `script.lights_off_faded` from turning it off. Turning a light on or off on the card swaps the hold to match, and the
 * lock on a row, or the Unlock button, lets a hold go.
 */
export const KEEP_OFF_LABEL = 'keep_off';
export const KEEP_ON_LABEL = 'keep_on';
/** How long a lock change shows before Home Assistant's registry has confirmed it. */
const KEEP_OFF_EXPECT_MS = 8000;
/** One fade of a held lock's colour, in ms; must match the animation length in room-lights.css (2.4s). */
const HELD_PULSE_MS = 2400;

/** What the Dim and Bright chips set, in percent. */
export const DIM_PCT = 30;
export const BRIGHT_PCT = 100;
/** How long a tap's result shows before Home Assistant has confirmed it. */
const EXPECT_MS = 4000;
/** Lights switched on from the card fade in over this many seconds, like the automations' lights (lights_on_unless_kept_off). */
const RAMP_SECONDS = 2;
/** Lights that switch on at once, never fade: the Dyson does its own fade, and the humidifiers' backlights would get a series of commands. */
const INSTANT_LIGHTS = new Set(['light.living_room_lamp', 'light.kitchen_sink', 'light.bedroom_humidifier_display_backlight', 'light.living_room_humidifier_display_backlight']);
const PREFS_KEY = 'flatwhite-room-lights';

const valid = (s?: string) => !!s && s !== 'unknown' && s !== 'unavailable';
/** Home Assistant's 0…255 brightness as a percentage (1…100), NaN when it reports none. */
export function percentOf(brightness: unknown): number {
  const b = Number(brightness);
  return brightness !== null && brightness !== undefined && Number.isFinite(b) && b > 0 ? Math.max(1, Math.min(100, Math.round(b / 2.55))) : NaN;
}
/** Whether a light can be dimmed: a light whose colour modes are more than on and off. Switches never. */
export function dimmable(entity: string, attributes: Record<string, any> | undefined): boolean {
  if (!entity.startsWith('light.')) return false;
  const modes = attributes?.supported_color_modes;
  if (Array.isArray(modes) && modes.length) return modes.some((m) => m !== 'onoff');
  return true;
}

/** A room on the switch, with its lights in the card's order. */
export interface LightGroup { id: string; name: string; icon?: string; lights: RoomLight[] }

/**
 * Lights by room: the rooms in `rooms`' order (those with no lights left out), then any other rooms the lights are in,
 * in the order their first light comes. `nameOf` names a room not in `rooms`.
 */
export function groupByRoom(lights: RoomLight[], rooms: RoomLightsRoom[], nameOf: (id: string) => string): LightGroup[] {
  const groups = new Map<string, LightGroup>();
  for (const r of rooms) groups.set(r.id, { id: r.id, name: r.name, icon: r.icon, lights: [] });
  for (const l of lights) {
    let g = groups.get(l.room);
    if (!g) { g = { id: l.room, name: nameOf(l.room), lights: [] }; groups.set(l.room, g); }
    g.lights.push(l);
  }
  // Lights in no area come last.
  return [...groups.values()].filter((g) => g.lights.length).sort((a, b) => Number(a.id === OTHER_ROOM) - Number(b.id === OTHER_ROOM));
}

interface Snapshot { online: boolean; on: boolean; pct: number; dimmable: boolean }
interface Row { entity: string; element: HTMLElement; bulb: HTMLButtonElement; track: HTMLElement; range?: HTMLInputElement; value: HTMLElement[]; held: boolean; lock: HTMLButtonElement }

/**
 * Lights, a room at a time. Built like the fan and Appliances cards: a room switch in the title bar picks the room
 * (each room carries a dot while any of its lights is on, the power button at the end switches the whole room), the
 * room's state under the heading, then a row per light: the bulb switches it, the capsule beside it sets the brightness
 * (a light that only switches is a capsule that fills when it's on). Dim and Bright set the whole room.
 *
 * Only used inside the home card, which creates it with `new` and hands it its rooms and the lights it knows (like the
 * Appliances card); every other light in Home Assistant joins them, in its own area.
 */
export class FlatwhiteRoomLightsCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: RoomLightsConfig = { lights: [], rooms: [] };
  private data?: Hass;
  private groups: LightGroup[] = [];
  /** The signature the groups were made from, so they are only remade when the lights or rooms change. */
  private groupKey = '';
  private nodes: Record<string, HTMLElement> = {};
  private tabButtons: HTMLButtonElement[] = [];
  private rows: Row[] = [];
  private preferences: Record<string, string> = loadPrefs(PREFS_KEY);
  private expected = new Map<string, { on: boolean; pct?: number; until: number }>();
  private expiry?: ReturnType<typeof setTimeout>;
  private dimmers = new Map<string, (v: number, final?: boolean) => void>();
  /** Hold changes sent to Home Assistant and not yet seen in its registry (`hold` undefined lets the light go). */
  private holdWish = new Map<string, { hold?: 'on' | 'off'; until: number }>();
  private error = '';

  setConfig(config: RoomLightsConfig) {
    this.config = { ...config };
    this.groupKey = '';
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
  getCardSize() {
    return 7;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 };
  }

  private entity(id?: string) {
    return id ? this.data?.states[id] : undefined;
  }

  /** A room the lights are in that the home card didn't list: Home Assistant's area name, else the id made readable. */
  private roomName(id: string): string {
    if (id === OTHER_ROOM) return 'Other';
    return this.data?.areas?.[id]?.name || id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }

  /** The lights by room, remade only when the lights or rooms change (a light added in Home Assistant shows straight away). */
  private refreshGroups() {
    const { rooms, room } = this.config;
    const lights = allLights(this.data, this.config.lights, new Set(this.config.hidden)).filter((l) => !room || l.room === room);
    const key = JSON.stringify([lights.map((l) => [l.entity, l.room, l.name, l.icon]), rooms]);
    if (key === this.groupKey) return;
    this.groupKey = key;
    this.groups = groupByRoom(lights, rooms, (id) => this.roomName(id));
  }

  /** The room the card shows: the one picked last on this browser if it is still there, else the first with a light on, else the first. */
  private get current(): LightGroup | undefined {
    return this.groups.find((g) => g.id === this.preferences.selected) ?? this.groups.find((g) => g.lights.some((l) => this.snapshot(l).on)) ?? this.groups[0];
  }

  /** Switches to this room, if the card holds it (also for the home card's room capsules). */
  select(room: string) {
    if (!this.groups.some((g) => g.id === room)) return;
    this.preferences.selected = room;
    savePrefs(PREFS_KEY, this.preferences);
    this.error = '';
    this.update();
  }

  /** For the "lights on" capsule: if the room shown has no light on, switches to the first room that has. */
  showLit() {
    if (this.current?.lights.some((l) => this.snapshot(l).on)) return;
    const lit = this.groups.find((g) => g.lights.some((l) => this.snapshot(l).on));
    if (lit) this.select(lit.id);
  }

  /** A light as Home Assistant reports it, with what the last tap asked for laid over it until HA agrees (or EXPECT_MS passes). */
  private snapshot(l: RoomLight): Snapshot {
    const e = this.entity(l.entity);
    const real: Snapshot = { online: connected(this.data) && valid(e?.state), on: e?.state === 'on', pct: percentOf(e?.attributes.brightness), dimmable: dimmable(l.entity, e?.attributes) };
    const wish = this.expected.get(l.entity);
    if (!wish) return real;
    const settled = real.on === wish.on && (wish.pct === undefined || !wish.on || Math.abs(real.pct - wish.pct) <= 1);
    if (settled || Date.now() > wish.until) { this.expected.delete(l.entity); return real; }
    return { ...real, on: wish.on, pct: wish.pct ?? real.pct };
  }

  /** The hold on a light, as its labels say it or as the card has just asked (until Home Assistant agrees): 'on' or 'off', else undefined. */
  private holdOf(id: string): 'on' | 'off' | undefined {
    const labels: unknown = this.data?.entities?.[id]?.labels;
    const list = Array.isArray(labels) ? labels : [];
    const real = list.includes(KEEP_ON_LABEL) ? 'on' : list.includes(KEEP_OFF_LABEL) ? 'off' : undefined;
    const wish = this.holdWish.get(id);
    if (!wish) return real;
    if (real === wish.hold || Date.now() > wish.until) { this.holdWish.delete(id); return real; }
    return wish.hold;
  }

  /** Only a light in the entity registry can carry a label, and only an admin can change one. */
  private canKeepOff(id: string): boolean {
    return !!this.data?.callWS && !!this.data.entities?.[id] && this.data.user?.is_admin !== false;
  }

  /**
   * Holds these lights 'on' or 'off' against the automations, or lets them go (undefined). Only the two hold labels change;
   * the others stay. Lights already that way, or that can't carry a label, are skipped. A failure is reported when holding.
   */
  private async setHold(ids: string[], hold: 'on' | 'off' | undefined) {
    const todo = ids.filter((id) => this.canKeepOff(id) && this.holdOf(id) !== hold);
    if (!todo.length) return;
    for (const id of todo) this.holdWish.set(id, { hold, until: Date.now() + KEEP_OFF_EXPECT_MS });
    this.update();
    const results = await Promise.allSettled(todo.map(async (id) => {
      // The full entry, so the labels written back are exactly the ones it has, with the two hold labels swapped.
      const entry = await this.data!.callWS!({ type: 'config/entity_registry/get', entity_id: id });
      const labels: string[] = Array.isArray(entry?.labels) ? entry.labels : [];
      const kept = labels.filter((l) => l !== KEEP_OFF_LABEL && l !== KEEP_ON_LABEL);
      const next = hold === 'on' ? [...kept, KEEP_ON_LABEL] : hold === 'off' ? [...kept, KEEP_OFF_LABEL] : kept;
      await this.data!.callWS!({ type: 'config/entity_registry/update', entity_id: id, labels: next });
    }));
    const failed = todo.filter((_, i) => results[i].status === 'rejected');
    for (const id of failed) this.holdWish.delete(id);
    if (failed.length && hold) this.error = failed.length === 1 ? 'Held, but automations may still change it. Try again.' : 'Held, but automations may still change some. Try again.';
    this.update();
  }

  /** The lock on a row: holds the light where it is (on or off), or lets go of the hold it has. */
  private lockToggle(l: RoomLight) {
    const hold = this.holdOf(l.entity);
    const s = this.snapshot(l);
    void this.setHold([l.entity], hold ? undefined : s.on ? 'on' : 'off');
  }

  /** Lets go of every hold on the lights in the room shown, so the automations run them again. */
  private unlockRoom() {
    const room = this.current;
    if (!room) return;
    void this.setHold(room.lights.map((l) => l.entity), undefined);
  }

  private name(l: RoomLight, room: LightGroup) {
    if (l.name) return l.name;
    const full = String(this.entity(l.entity)?.attributes.friendly_name ?? l.entity.replace(/^\w+\./, '').replace(/_/g, ' '));
    // "Living room Floor lamp" in the Living room is the "Floor lamp".
    const short = full.toLowerCase().startsWith(room.name.toLowerCase() + ' ') ? full.slice(room.name.length + 1) : full;
    return short.replace(/^./, (c) => c.toUpperCase());
  }

  private ensureDOM() {
    if (this.nodes.card) return;
    const style = el('style');
    style.textContent = css + glass + lightsCss;
    this.root.append(style);
    const card = el('ha-card' as any, 'room-lights') as HTMLElement;
    this.nodes.card = card;
    this.root.append(card);

    // Header: the heading, then the room switch with the power button at its end.
    const header = el('header');
    const heading = el('div', 'heading');
    this.nodes.title = el('h2');
    this.nodes.maker = el('span', 'maker');
    heading.append(this.nodes.title, this.nodes.maker);
    const tabs = el('div', 'segmented room-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Room and power');
    this.nodes.strip = el('div', 'tab-strip');
    this.nodes.power = button('Turn the lights on', 'mdi:power', () => void this.powerRoom(), 'segment power');
    tabs.append(this.nodes.strip, this.nodes.power);
    this.nodes.tabs = tabs;
    header.append(heading, tabs);

    // The room at a glance: how many lights are on and how bright.
    const summary = el('div', 'summary');
    this.nodes.status = el('div', 'status');
    this.nodes.status.setAttribute('role', 'status');
    this.nodes.detail = el('div', 'detail');
    summary.append(this.nodes.status, this.nodes.detail);

    this.nodes.list = el('div', 'list');
    this.nodes.list.setAttribute('role', 'list');

    // Footer: Dim and Bright for the room on the left, the home's count on the right.
    const footer = el('footer');
    const chips = el('div', 'chips');
    this.nodes.dim = this.chip('mdi:brightness-4', 'Dim', () => void this.preset(DIM_PCT));
    this.nodes.bright = this.chip('mdi:brightness-7', 'Bright', () => void this.preset(BRIGHT_PCT));
    this.nodes.unlock = this.chip('mdi:lock-open-variant-outline', 'Unlock', () => this.unlockRoom());
    this.nodes.unlock.title = 'Let the automations control every light in this room again';
    chips.append(this.nodes.dim, this.nodes.bright, this.nodes.unlock);
    this.nodes.home = el('span', 'home-count');
    footer.append(chips, this.nodes.home);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    card.append(header, summary, this.nodes.list, footer, this.nodes.error);
  }

  private chip(glyph: string, label: string, action: () => void) {
    const b = el('button', 'chip');
    b.type = 'button';
    b.append(icon(glyph), el('span', '', label));
    b.addEventListener('click', action);
    return b;
  }

  private makeRow(l: RoomLight, room: LightGroup): Row {
    const name = this.name(l, room);
    const s = this.snapshot(l);
    const element = el('div', 'row');
    element.setAttribute('role', 'listitem');
    element.dataset.entity = l.entity;
    const glyph = l.icon || this.entity(l.entity)?.attributes.icon || (l.entity.startsWith('switch.') ? 'mdi:power-socket-eu' : 'mdi:lightbulb-outline');
    const bulb = button(`Turn ${name} on`, glyph, () => void this.toggle(l.entity), 'bulb');
    // Two copies of the label: the second, in the fill's colour, shows only over the fill, so the text reads on both.
    const labels = () => {
      const out: HTMLElement[] = [];
      const value: HTMLElement[] = [];
      for (const cls of ['label', 'label over']) {
        const label = el('span', cls);
        label.setAttribute('aria-hidden', 'true');
        const v = el('span', 'level-text');
        label.append(el('span', 'name', name), v);
        out.push(label);
        value.push(v);
      }
      return { out, value };
    };
    // On an off light: whether automations may turn it on. Tapping it toggles the Keep off label.
    const lock = button(`Hold ${name}`, 'mdi:lock-open-variant-outline', () => this.lockToggle(l), 'lock');
    const row: Row = { entity: l.entity, element, bulb, track: el('div'), value: [], held: false, lock };
    if (s.dimmable) {
      const track = el('div', 'track');
      const range = el('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.step = '1';
      range.setAttribute('aria-label', `${name} brightness`);
      range.addEventListener('pointerdown', () => (row.held = true));
      range.addEventListener('input', () => {
        row.held = true;
        this.paintLevel(row, Number(range.value), true);
        this.dim(l.entity, Number(range.value));
      });
      range.addEventListener('change', () => {
        row.held = false;
        this.dim(l.entity, Number(range.value), true);
      });
      const { out, value } = labels();
      track.append(range, ...out);
      row.track = track;
      row.range = range;
      row.value = value;
    } else {
      // Only on and off: the capsule is a button that fills when the light is on.
      const track = el('button', 'track switch');
      track.type = 'button';
      track.addEventListener('click', () => void this.toggle(l.entity));
      const { out, value } = labels();
      track.append(...out);
      row.track = track;
      row.value = value;
    }
    const more = button(`More about ${name}`, 'mdi:dots-horizontal', () => moreInfo(this, l.entity), 'more');
    element.append(bulb, row.track, lock, more);
    return row;
  }

  /** The fill and the label at `pct` (0 = off). `live` while the finger drags: the fill follows it without easing. */
  private paintLevel(row: Row, pct: number, live = false) {
    setStyleProp(row.track, '--lv', `${pct}%`);
    row.track.classList.toggle('live', live);
    for (const v of row.value) setText(v, pct > 0 ? `${pct}%` : 'Off');
  }

  private update() {
    if (!this.nodes.card) return;
    this.refreshGroups();
    const room = this.current;
    const dark = this.getAttribute('appearance')
      ? this.getAttribute('appearance') === 'dark'
      : this.data?.themes?.darkMode ?? matchMedia('(prefers-color-scheme:dark)').matches;
    const style = this.config.style === 'glass' ? 'glass' : 'signature';
    setAttr(this.nodes.card, 'class', `room-lights ${dark ? 'dark' : 'light'} ${style}`);
    setText(this.nodes.title, 'Lights');
    setText(this.nodes.maker, room?.name ?? '');

    // The room switch: a tab per room with a dot while any of its lights is on; one room gets the power button alone.
    const multi = this.groups.length > 1;
    setChildren(this.nodes.strip, multi ? this.groups.map((g) => g.id + '=' + g.name).join() : 'single', () => {
      this.tabButtons = (multi ? this.groups : []).map((g) => {
        const b = el('button', 'segment tab');
        b.type = 'button';
        b.dataset.value = g.id;
        b.title = `Show the lights in ${g.name}`;
        const dot = el('span', 'run');
        dot.setAttribute('aria-hidden', 'true');
        b.append(dot, el('span', '', g.name));
        b.addEventListener('click', () => this.select(g.id));
        return b;
      });
      return this.tabButtons;
    });
    this.nodes.strip.hidden = !multi;
    for (const b of this.tabButtons) {
      const g = this.groups.find((x) => x.id === b.dataset.value);
      const selected = g === room;
      b.classList.toggle('selected', selected);
      setAttr(b, 'aria-pressed', String(selected));
      b.classList.toggle('running', !!g?.lights.some((l) => this.snapshot(l).on));
      // Bring the picked room into view when the strip scrolls (many rooms on a narrow card).
      if (selected && !b.classList.contains('seen')) {
        for (const o of this.tabButtons) o.classList.remove('seen');
        b.classList.add('seen');
        // Scrolls the strip only, never the page.
        requestAnimationFrame(() => {
          const strip = this.nodes.strip;
          const left = b.offsetLeft - strip.offsetLeft;
          if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
          else if (left + b.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left + b.offsetWidth - strip.clientWidth + 8;
        });
      }
    }

    const states = (room?.lights ?? []).map((l) => ({ l, s: this.snapshot(l) }));
    const on = states.filter((x) => x.s.on);
    const online = states.some((x) => x.s.online);
    const levels = on.map((x) => (x.s.dimmable && Number.isFinite(x.s.pct) ? x.s.pct : 100));
    const average = levels.length ? Math.round(levels.reduce((a, b) => a + b, 0) / levels.length) : 0;
    const total = states.length;
    const held = states.filter((x) => x.s.online && this.holdOf(x.l.entity)).length;
    // Home Assistant is connected but reaches none of the room's lights: they are offline (often switched off at the wall).
    const offline = !online && connected(this.data);
    setText(this.nodes.status, !room ? 'No lights' : !online ? (offline ? 'Offline' : 'Unavailable') : !on.length ? 'All off' : on.length === total ? (total === 1 ? 'On' : 'All on') : `${on.length} of ${total} on`);
    setText(
      this.nodes.detail,
      !room ? '' : !online ? (offline ? 'Check that the lights have power' : 'Check the Home Assistant connection') : on.length ? `${average}% brightness · ${on.map((x) => this.name(x.l, room)).slice(0, 2).join(', ')}${on.length > 2 ? ` +${on.length - 2}` : ''}` : `${total} ${total === 1 ? 'light' : 'lights'} in ${room.name}${held ? ` · ${held} held` : ''}`,
    );

    const power = this.nodes.power as HTMLButtonElement;
    power.disabled = !online;
    const label = on.length ? `Turn off the lights in ${room?.name ?? 'this room'}` : `Turn on the lights in ${room?.name ?? 'this room'}`;
    setAttr(power, 'aria-label', label);
    setAttr(power, 'title', label);
    setAttr(power, 'aria-pressed', String(on.length > 0));
    power.classList.toggle('on', on.length > 0);

    // A row per light; rebuilt only when the room or its lights change.
    setChildren(this.nodes.list, room ? room.id + ':' + room.lights.map((l) => l.entity + (this.snapshot(l).dimmable ? '+' : '')).join() : '', () => {
      this.rows = room ? room.lights.map((l) => this.makeRow(l, room)) : [];
      return this.rows.map((r) => r.element);
    });
    for (const row of this.rows) {
      const l = room?.lights.find((x) => x.entity === row.entity);
      if (!l) continue;
      const s = this.snapshot(l);
      row.element.classList.toggle('on', s.on);
      row.element.classList.toggle('offline', !s.online);
      row.bulb.disabled = !s.online;
      const name = this.name(l, room!);
      setAttr(row.bulb, 'aria-label', `Turn ${name} ${s.on ? 'off' : 'on'}`);
      setAttr(row.bulb, 'title', `Turn ${name} ${s.on ? 'off' : 'on'}`);
      setAttr(row.bulb, 'aria-pressed', String(s.on));
      const pct = !s.online || !s.on ? 0 : s.dimmable && Number.isFinite(s.pct) ? s.pct : 100;
      if (row.range) {
        row.range.disabled = !s.online;
        // A drag in progress keeps the finger's value; Home Assistant's comes back once it is let go.
        if (!row.held) {
          if (row.range.value !== String(pct)) row.range.value = String(pct);
          this.paintLevel(row, pct);
        }
      } else {
        (row.track as HTMLButtonElement).disabled = !s.online;
        setAttr(row.track, 'aria-label', `${name}: ${s.on ? 'on' : 'off'}`);
        setAttr(row.track, 'aria-pressed', String(s.on));
        this.paintLevel(row, pct);
        for (const v of row.value) setText(v, s.on ? 'On' : 'Off');
      }
      if (!s.online) for (const v of row.value) setText(v, connected(this.data) ? 'Offline' : 'Unavailable');

      // The lock shows on every light the card can hold: it keeps the light on or off against the automations.
      const lockable = s.online && this.canKeepOff(l.entity);
      const hold = this.holdOf(l.entity);
      const rowKept = lockable && !!hold;
      row.lock.hidden = !lockable;
      row.element.classList.toggle('lockable', lockable);
      row.element.classList.toggle('kept', rowKept);
      // A held lock starts its fade on the shared clock, the moment it becomes held. Changing the delay of a running fade
      // would shift it, so it is set only then (and cleared when the hold goes).
      if (rowKept && !row.lock.classList.contains('kept')) row.lock.style.animationDelay = `-${Date.now() % HELD_PULSE_MS}ms`;
      else if (!rowKept) row.lock.style.animationDelay = '';
      row.lock.classList.toggle('kept', rowKept);
      const lockLabel = rowKept ? `${name} is held ${hold}, so automations can't change it. Tap to let them again.` : `Hold ${name} ${s.on ? 'on' : 'off'} against the automations`;
      setAttr(row.lock, 'aria-label', lockLabel);
      setAttr(row.lock, 'title', lockLabel);
      setAttr(row.lock, 'aria-pressed', String(rowKept));
      const glyph = row.lock.querySelector('ha-icon');
      if (glyph) setAttr(glyph, 'icon', rowKept ? 'mdi:lock' : 'mdi:lock-open-variant-outline');
    }

    const anyDim = states.some((x) => x.s.dimmable && x.s.online);
    for (const chip of [this.nodes.dim, this.nodes.bright] as HTMLButtonElement[]) {
      chip.hidden = !anyDim;
      chip.disabled = !online;
    }
    setAttr(this.nodes.dim, 'title', `Dim ${on.length ? 'the lights that are on' : 'every light'} in ${room?.name ?? 'this room'} to ${DIM_PCT}%`);
    setAttr(this.nodes.bright, 'title', `Set ${on.length ? 'the lights that are on' : 'every light'} in ${room?.name ?? 'this room'} to full brightness`);

    // Unlock only shows when some light in the room is held.
    this.nodes.unlock.hidden = !room?.lights.some((l) => this.holdOf(l.entity));

    // Across every room, so the rest of the home shows without switching.
    const all = this.groups.flatMap((g) => g.lights);
    const homeOn = all.filter((l) => this.snapshot(l).on).length;
    setText(this.nodes.home, all.length && multi ? (homeOn ? `${homeOn} on at home` : 'All off at home') : '');

    setText(this.nodes.error, this.error);
    this.nodes.error.hidden = !this.error;
  }

  /** Shows `on` (and `pct`) for these lights at once, until Home Assistant reports the same. */
  private intend(ids: string[], on: boolean, pct?: number) {
    for (const id of ids) this.expected.set(id, { on, pct, until: Date.now() + EXPECT_MS });
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.update(), EXPECT_MS + 50);
    this.error = '';
  }

  /** Calls `service` on these entities, a call per domain (lights and switches). On failure the card goes back to what HA reports. */
  private async call(ids: string[], service: 'turn_on' | 'turn_off', data: Record<string, unknown> = {}, ramp = false) {
    if (!ids.length || !connected(this.data)) return;
    const byDomain = new Map<string, string[]>();
    for (const id of ids) byDomain.set(id.split('.')[0], [...(byDomain.get(id.split('.')[0]) ?? []), id]);
    const calls: Promise<unknown>[] = [];
    for (const [domain, list] of byDomain) {
      const send = (targets: string[], extra: Record<string, unknown>) => {
        if (targets.length) calls.push(this.data!.callService(domain, service, { entity_id: targets.length === 1 ? targets[0] : targets, ...extra }));
      };
      if (domain !== 'light') { send(list, {}); continue; }
      // Only a light switched on or off from a tap fades; a drag on the capsule (Dim) stays instant, or it would lag behind the finger.
      if (!ramp) { send(list, data); continue; }
      send(list.filter((id) => INSTANT_LIGHTS.has(id)), data);
      send(list.filter((id) => !INSTANT_LIGHTS.has(id)), { transition: RAMP_SECONDS, ...data });
    }
    try {
      await Promise.all(calls);
    } catch {
      for (const id of ids) this.expected.delete(id);
      this.error = ids.length === 1 ? 'That light didn\'t respond. Try again.' : 'Some lights didn\'t respond. Try again.';
    } finally {
      this.update();
    }
  }

  private find(id: string) {
    return this.groups.flatMap((g) => g.lights).find((l) => l.entity === id);
  }

  private async toggle(id: string) {
    const l = this.find(id);
    if (!l) return;
    const s = this.snapshot(l);
    if (!s.online) return;
    this.intend([id], !s.on);
    this.update();
    // A tap holds the light in the state it now has, so the automations can't undo it.
    void this.setHold([id], s.on ? 'off' : 'on');
    await this.call([id], s.on ? 'turn_off' : 'turn_on', {}, true);
  }

  /** Brightness from the capsule: follows the drag (throttled), and 0 when let go turns the light off. */
  private dim(id: string, pct: number, final = false) {
    if (!connected(this.data)) return;
    if (final && pct <= 0) {
      this.intend([id], false);
      this.update();
      void this.setHold([id], 'off');
      void this.call([id], 'turn_off', {}, true);
      return;
    }
    if (pct <= 0) return;
    this.intend([id], true, pct);
    void this.setHold([id], 'on');
    let d = this.dimmers.get(id);
    if (!d) {
      d = throttle((v) => void this.call([id], 'turn_on', { brightness_pct: v }));
      this.dimmers.set(id, d);
    }
    d(pct, final);
    if (final) this.update();
  }

  /** The power button: with any light in the room on, all of them off; with all off, all on. */
  private async powerRoom() {
    const room = this.current;
    if (!room) return;
    const states = room.lights.map((l) => ({ l, s: this.snapshot(l) })).filter((x) => x.s.online);
    const anyOn = states.some((x) => x.s.on);
    const ids = states.filter((x) => x.s.on === anyOn).map((x) => x.l.entity);
    this.intend(ids, !anyOn);
    this.update();
    // Off holds every light in the room off; on holds the lights it turned on.
    void this.setHold(anyOn ? states.map((x) => x.l.entity) : ids, anyOn ? 'off' : 'on');
    await this.call(ids, anyOn ? 'turn_off' : 'turn_on', {}, true);
  }

  /** Dim and Bright: the room's lights that are on, or every dimmable light in it when none is. */
  private async preset(pct: number) {
    const room = this.current;
    if (!room) return;
    const states = room.lights.map((l) => ({ l, s: this.snapshot(l) })).filter((x) => x.s.online && x.s.dimmable);
    const lit = states.filter((x) => x.s.on);
    const ids = (lit.length ? lit : states).map((x) => x.l.entity);
    this.intend(ids, true, pct);
    this.update();
    void this.setHold(ids, 'on');
    await this.call(ids, 'turn_on', { brightness_pct: pct }, true);
  }
}

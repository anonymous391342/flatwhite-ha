import { el, icon, connected, emitError, loadPrefs, savePrefs, readable, setAttr, setChildren, setStyleProp, setText, type Hass, type Entity } from './types';
import css from './vacuum-dock.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { photo as photoUrl, bindPhoto } from './photos';
import {
  calibration, issueIcon, MODES, parseRooms, SETTINGS, STATUS,
  type Calibration, type MapRoom, type Room,
} from './vacuum';

/**
 * Robot vacuum card — Dock variant (Dreame / Mova via dreame_vacuum):
 * tabbed into Map (live map + room pills), Vacuum (mode + one-tap settings),
 * and Dock (drying/washing/emptying controls, tank alerts, silent/auto-dry).
 * Automatically switches to Map when a cleaning task starts or is running.
 */
export interface VacuumDockConfig {
  type?: string;
  entity: string;
  name?: string;
  dry_entity?: string;
  wash_entity?: string;
  empty_entity?: string;
}

export type VacuumTab = 'map' | 'vacuum';
type DockActionKey = 'dry' | 'wash' | 'empty';

const TABS: { key: VacuumTab; label: string; glyph: string }[] = [
  { key: 'map', label: 'Map', glyph: 'mdi:map-outline' },
  { key: 'vacuum', label: 'Vacuum', glyph: 'mdi:tune' },
];

interface DockActionSpec {
  key: DockActionKey;
  label: string;
  activeLabel: string;
  glyph: string;
  activeGlyph: string;
  configKey: 'dry_entity' | 'wash_entity' | 'empty_entity';
  idleCandidates: string[];
  activeCandidates: string[];
}

const DOCK_ACTIONS: DockActionSpec[] = [
  {
    key: 'dry',
    label: 'Dry mop',
    activeLabel: 'Stop drying',
    glyph: 'mdi:hair-dryer',
    activeGlyph: 'mdi:hair-dryer-outline',
    configKey: 'dry_entity',
    idleCandidates: ['button.{o}_manual_drying', 'button.{o}_start_drying', 'button.{o}_drying', 'switch.{o}_drying'],
    activeCandidates: ['button.{o}_stop_drying', 'button.{o}_manual_drying', 'button.{o}_drying', 'switch.{o}_drying'],
  },
  {
    key: 'wash',
    label: 'Wash mop',
    activeLabel: 'Washing…',
    glyph: 'mdi:water-sync',
    activeGlyph: 'mdi:water-sync',
    configKey: 'wash_entity',
    idleCandidates: ['button.{o}_self_clean', 'button.{o}_base_station_cleaning', 'button.{o}_wash_mop', 'button.{o}_start_washing', 'switch.{o}_self_clean'],
    activeCandidates: ['button.{o}_self_clean', 'switch.{o}_self_clean'],
  },
  {
    key: 'empty',
    label: 'Empty bin',
    activeLabel: 'Emptying…',
    glyph: 'mdi:delete-empty-outline',
    activeGlyph: 'mdi:delete-empty',
    configKey: 'empty_entity',
    idleCandidates: ['button.{o}_start_auto_empty', 'button.{o}_auto_empty', 'button.{o}_empty_dustbin', 'button.{o}_dust_collection'],
    activeCandidates: ['button.{o}_start_auto_empty', 'button.{o}_auto_empty'],
  },
];

const DOCK_TOGGLES: { suffix: string; label: string; glyph: string }[] = [
  { suffix: 'silent_drying', label: 'Silent dry', glyph: 'mdi:volume-off' },
  { suffix: 'auto_drying', label: 'Auto-dry', glyph: 'mdi:autorenew' },
  { suffix: 'dnd', label: 'DND', glyph: 'mdi:moon-waning-crescent' },
];

const OK_STATUS = /^(?:ok|normal|none|no[ _-]?warning|ready|installed|sufficient|0|unknown|unavailable|off|false)$/i;

export class FlatwhiteVacuumDockCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: VacuumDockConfig = { entity: '' };
  private data?: Hass;
  private nodes: Record<string, HTMLElement> = {};
  private tabButtons = new Map<VacuumTab, HTMLButtonElement>();
  private tabPanes = new Map<VacuumTab, HTMLElement>();
  private roomPins = new Map<number, HTMLButtonElement>();
  private roomPills = new Map<number, HTMLButtonElement>();
  private modeButtons = new Map<string, HTMLButtonElement>();
  private settingButtons = new Map<string, HTMLButtonElement>();
  private dockButtons = new Map<DockActionKey, HTMLButtonElement>();
  private dockToggleButtons = new Map<string, HTMLButtonElement>();
  private statNodes: Record<string, { box: HTMLElement; value: HTMLElement }> = {};
  private selected = new Set<number>();
  private openSetting: string | null = null;
  private tab: VacuumTab = 'map';
  private chosenTab?: VacuumTab;
  private wasRunning = false;
  private busy = false;
  private mapSrc = '';

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: VacuumDockConfig) {
    if (!config.entity?.startsWith('vacuum.')) throw new Error('Select a vacuum entity.');
    this.config = { ...config };
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  getCardSize() { return 7; }
  getGridOptions() { return { columns: 12, rows: 6, min_columns: 6, min_rows: 5 }; }
  static getStubConfig(hass: Hass) {
    return { entity: Object.keys(hass.states).find((id) => id.startsWith('vacuum.')) || 'vacuum.robot' };
  }

  selectTab(tab: VacuumTab, user = true) {
    if (user) this.chosenTab = tab;
    this.tab = tab;
    this.applyTab();
  }

  private applyTab() {
    for (const [k, pane] of this.tabPanes) pane.hidden = k !== this.tab;
    for (const [k, btn] of this.tabButtons) {
      const on = k === this.tab;
      btn.classList.toggle('selected', on);
      setAttr(btn, 'aria-selected', String(on));
    }
    if (this.tab === 'map') this.layoutMap();
  }

  private get object() { return this.config.entity.split('.')[1] ?? ''; }
  private e(domain: string, suffix = ''): Entity | undefined {
    return this.data?.states[suffix ? `${domain}.${this.object}_${suffix}` : this.config.entity];
  }

  private resolveCandidate(explicit: string | undefined, patterns: string[]): Entity | undefined {
    if (explicit && this.data?.states[explicit]) return this.data.states[explicit];
    for (const p of patterns) {
      const id = p.replace('{o}', this.object);
      const ent = this.data?.states[id];
      if (ent && ent.state !== 'unavailable') return ent;
    }
    for (const p of patterns) {
      const id = p.replace('{o}', this.object);
      if (this.data?.states[id]) return this.data.states[id];
    }
    return undefined;
  }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.entity) return;
    const style = el('style');
    style.textContent = css + glass;
    const card = el('article', 'vacuum light');
    this.nodes.card = card;

    const head = el('header');
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.status = el('p', 'status');
    this.nodes.issue = el('span', 'issue');
    this.nodes.issue.setAttribute('role', 'status');
    this.nodes.issue.hidden = true;
    titles.append(this.nodes.name, this.nodes.status, this.nodes.issue);
    this.nodes.battery = el('span', 'chip');
    const product = el('img', 'product');
    product.alt = '';
    bindPhoto(product, photoUrl('vacuum.webp'));
    head.append(titles, this.nodes.battery, product);

    // Glass tab switch (Map / Vacuum / Dock)
    const tabSwitch = el('div', 'tab-switch');
    tabSwitch.setAttribute('role', 'tablist');
    tabSwitch.setAttribute('aria-label', 'Vacuum sections');
    for (const t of TABS) {
      const b = el('button', 'tab');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.dataset.tab = t.key;
      const dot = el('span', 'run');
      dot.setAttribute('aria-hidden', 'true');
      b.append(icon(t.glyph), el('span', '', t.label), dot);
      b.addEventListener('click', () => this.selectTab(t.key, true));
      tabSwitch.append(b);
      this.tabButtons.set(t.key, b);
    }
    this.nodes.tabSwitch = tabSwitch;

    // 1. Map tab
    const mapPane = el('div', 'tab-pane');
    mapPane.setAttribute('role', 'tabpanel');
    const map = el('div', 'map');
    const img = el('img');
    img.alt = 'Cleaning map';
    img.decoding = 'async';
    this.nodes.map = img;
    this.nodes.mapEmpty = el('div', 'map-empty');
    this.nodes.mapEmpty.append(icon('mdi:map-outline'), el('span', '', 'Map not available yet'));
    this.nodes.progress = el('div', 'progress');
    this.nodes.pins = el('div', 'pins');
    this.nodes.pins.setAttribute('role', 'group');
    this.nodes.pins.setAttribute('aria-label', 'Map room pins');
    // Hint and Clear float on the map, so the map keeps the height a separate row would take.
    const top = el('div', 'map-top');
    this.nodes.roomsHint = el('span', 'hint');
    this.nodes.clear = el('button', 'clear');
    (this.nodes.clear as HTMLButtonElement).type = 'button';
    this.nodes.clear.append(icon('mdi:close'), el('span', '', 'Clear'));
    this.nodes.clear.addEventListener('click', () => { this.selected.clear(); this.update(); });
    top.append(this.nodes.roomsHint, this.nodes.clear);
    map.append(img, this.nodes.pins, this.nodes.mapEmpty, top, this.nodes.progress);
    this.nodes.mapBox = map;
    img.addEventListener('load', () => this.layoutMap());
    map.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('.pin, .map-top button')) return; this.pickAt(e); });
    this.resize = new ResizeObserver(() => this.layoutMap());
    this.resize.observe(map);

    const roomsBlock = el('div', 'rooms-block');
    this.nodes.roomPills = el('div', 'rooms');
    this.nodes.roomPills.setAttribute('role', 'group');
    this.nodes.roomPills.setAttribute('aria-label', 'Rooms to clean');
    roomsBlock.append(this.nodes.roomPills);
    this.nodes.roomsBlock = roomsBlock;
    mapPane.append(map, roomsBlock);
    this.tabPanes.set('map', mapPane);

    // 2. Vacuum settings tab
    const vacuumPane = el('div', 'tab-pane controls-block');
    vacuumPane.setAttribute('role', 'tabpanel');
    // What the run has done so far; only while the robot is out.
    const stats = el('div', 'stats');
    for (const key of ['room', 'area', 'time']) {
      const box = el('div', 'stat');
      const value = el('span', 'stat-value');
      box.append(value, el('span', 'stat-label', key === 'room' ? 'Room' : key === 'area' ? 'Cleaned' : 'Time'));
      stats.append(box);
      this.statNodes[key] = { box, value };
    }
    stats.hidden = true;
    this.nodes.stats = stats;
    const sectionHead = (label: string, note?: HTMLElement) => {
      const h = el('div', 'section-head');
      h.append(el('span', '', label));
      if (note) h.append(note);
      return h;
    };
    this.nodes.modeNote = el('span', 'note');
    const modes = el('div', 'modes');
    modes.setAttribute('role', 'radiogroup');
    modes.setAttribute('aria-label', 'Cleaning mode');
    for (const m of MODES) {
      const b = el('button', 'mode');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.append(icon(m.glyph), el('span', '', m.label));
      b.addEventListener('click', () => void this.setMode(m.value));
      modes.append(b);
      this.modeButtons.set(m.value, b);
    }
    this.nodes.modes = modes;

    const settings = el('div', 'settings');
    for (const st of SETTINGS) {
      const b = el('button', 'setting');
      b.type = 'button';
      const top = el('span', 'setting-top');
      top.append(icon(st.glyph), el('span', 'setting-label', st.label));
      const bars = el('span', 'bars');
      bars.setAttribute('aria-hidden', 'true');
      b.append(top, el('span', 'setting-value'), bars);
      b.addEventListener('click', () => {
        this.openSetting = this.openSetting === st.key ? null : st.key;
        this.update();
      });
      settings.append(b);
      this.settingButtons.set(st.key, b);
    }
    this.nodes.settings = settings;

    this.nodes.drawer = el('div', 'setting-drawer');
    this.nodes.drawer.setAttribute('role', 'radiogroup');
    this.nodes.drawer.hidden = true;
    vacuumPane.append(stats, sectionHead('Cleaning mode', this.nodes.modeNote), modes, sectionHead('Intensity'), settings, this.nodes.drawer);
    this.tabPanes.set('vacuum', vacuumPane);

    // 3. Dock settings tab
    const dockPanel = el('section', 'dock-panel');
    dockPanel.setAttribute('aria-label', 'Dock controls');
    const dockHead = el('div', 'dock-head');
    const dockTitle = el('span', 'dock-title');
    dockTitle.append(icon('mdi:home-lightning-bolt-outline'), el('span', '', 'Dock'));
    this.nodes.dockState = el('span', 'dock-state');
    dockHead.append(dockTitle, this.nodes.dockState);

    this.nodes.dockProgress = el('div', 'dock-progress');
    this.nodes.dockProgressFill = el('div', 'dock-progress-fill');
    this.nodes.dockProgress.append(this.nodes.dockProgressFill);
    this.nodes.dockProgress.hidden = true;

    this.nodes.dockAlerts = el('div', 'dock-alerts');
    this.nodes.dockAlerts.hidden = true;

    const dockActions = el('div', 'dock-actions');
    for (const spec of DOCK_ACTIONS) {
      const b = el('button', 'dock-btn');
      b.type = 'button';
      b.dataset.action = spec.key;
      b.addEventListener('click', () => void this.triggerDockAction(spec));
      dockActions.append(b);
      this.dockButtons.set(spec.key, b);
    }
    this.nodes.dockActions = dockActions;

    const dockToggles = el('div', 'dock-toggles');
    for (const tg of DOCK_TOGGLES) {
      const b = el('button', 'dock-toggle');
      b.type = 'button';
      b.append(icon(tg.glyph), el('span', '', tg.label));
      b.addEventListener('click', () => void this.toggleDockSwitch(tg.suffix));
      dockToggles.append(b);
      this.dockToggleButtons.set(tg.suffix, b);
    }
    this.nodes.dockToggles = dockToggles;

    dockPanel.append(dockHead, this.nodes.dockProgress, this.nodes.dockAlerts, dockActions, dockToggles);
    this.nodes.dockPanel = dockPanel;
    vacuumPane.append(dockPanel);

    const actions = el('div', 'actions');
    this.nodes.actions = actions;
    this.nodes.primary = el('button', 'primary');
    (this.nodes.primary as HTMLButtonElement).type = 'button';
    this.nodes.primary.addEventListener('click', () => void this.primary());
    this.nodes.dock = el('button', 'secondary');
    (this.nodes.dock as HTMLButtonElement).type = 'button';
    this.nodes.dock.addEventListener('click', () => void this.call('vacuum', 'return_to_base', { entity_id: this.config.entity }));
    actions.append(this.nodes.primary, this.nodes.dock);

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    const panes = el('div', 'panes');
    panes.append(mapPane, vacuumPane);
    // The action bar is the card's last row and never scrolls, whichever tab is open.
    card.append(head, tabSwitch, panes, this.nodes.error, actions);
    this.root.replaceChildren(style, card);
    this.applyTab();
    this.applyAppearance();
  }

  private async call(domain: string, service: string, data: Record<string, unknown>) {
    if (this.busy || !this.data) return;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService(domain, service, data);
      if (domain === 'dreame_vacuum') this.selected.clear();
    } catch (err) {
      const message = `The vacuum didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.busy = false;
      this.update();
    }
  }

  private primary() {
    const state = this.e('vacuum')?.state;
    if (state === 'cleaning') return this.call('vacuum', 'pause', { entity_id: this.config.entity });
    this.chosenTab = undefined;
    this.selectTab('map', false);
    if (state === 'paused') return this.call('vacuum', 'start', { entity_id: this.config.entity });
    if (this.selected.size) {
      return this.call('dreame_vacuum', 'vacuum_clean_segment', { entity_id: this.config.entity, segments: [...this.selected] });
    }
    return this.call('vacuum', 'start', { entity_id: this.config.entity });
  }

  private setSetting(key: string, option: string) {
    this.openSetting = null;
    return this.call('select', 'select_option', { entity_id: `select.${this.object}_${key}`, option });
  }

  private setMode(value: string) {
    return this.call('select', 'select_option', { entity_id: `select.${this.object}_cleaning_mode`, option: value });
  }

  private dockActivity() {
    const base = this.e('sensor', 'self_wash_base_status')?.state ?? '';
    const dryPct = Number.parseFloat(this.e('sensor', 'drying_progress')?.state ?? '');
    const dryLeft = Number.parseFloat(this.e('sensor', 'drying_left')?.state ?? '');
    const autoEmpty = this.e('sensor', 'auto_empty_status')?.state ?? '';
    const dustColl = this.e('sensor', 'dust_collection')?.state ?? '';

    const drying = /dry/i.test(base) || (Number.isFinite(dryPct) && dryPct > 0 && dryPct < 100);
    const washing = /wash|clean/i.test(base) && !/idle|complete|none|unknown|unavailable/i.test(base);
    const emptying = (/empty/i.test(base) || /empty|active|running|collecting/i.test(autoEmpty) || /active|running|collecting/i.test(dustColl))
      && !/idle|none|unknown|unavailable/i.test(autoEmpty || base);

    return { base, dryPct, dryLeft, drying, washing, emptying };
  }

  private triggerDockAction(spec: DockActionSpec) {
    const act = this.dockActivity();
    const active = spec.key === 'dry' ? act.drying : spec.key === 'wash' ? act.washing : act.emptying;
    const ent = this.resolveCandidate(this.config[spec.configKey], active ? spec.activeCandidates : spec.idleCandidates);
    if (!ent) return;
    const domain = ent.entity_id.split('.')[0];
    if (domain === 'switch') {
      return this.call('switch', active ? 'turn_off' : 'turn_on', { entity_id: ent.entity_id });
    }
    return this.call('button', 'press', { entity_id: ent.entity_id });
  }

  private toggleDockSwitch(suffix: string) {
    const ent = this.e('switch', suffix);
    if (!ent) return;
    return this.call('switch', ent.state === 'on' ? 'turn_off' : 'turn_on', { entity_id: ent.entity_id });
  }

  /**
   * A select's state and options. The robot reports its selects as unavailable (options: ["unavailable"]) while it
   * cleans, so the last good reading is kept, also across reloads, and shown greyed out in the meantime.
   */
  private memo: Record<string, { state: string; options: string[] }> = {};
  private memoLoaded = false;
  private select(key: string): { state: string; options: string[]; live: boolean } {
    const store = 'flatwhite-vacuum-dock:' + this.config.entity;
    if (!this.memoLoaded) {
      this.memoLoaded = true;
      try { this.memo = JSON.parse(loadPrefs(store).selects || '{}'); } catch { this.memo = {}; }
    }
    const ent = this.e('select', key);
    const options: string[] = (ent?.attributes.options ?? []).filter((o: string) => o !== 'unavailable' && o !== 'unknown');
    if (ent && ent.state !== 'unavailable' && ent.state !== 'unknown' && options.length) {
      const m = this.memo[key];
      if (!m || m.state !== ent.state || m.options.join() !== options.join()) {
        this.memo[key] = { state: ent.state, options };
        savePrefs(store, { selects: JSON.stringify(this.memo) });
      }
      return { state: ent.state, options, live: true };
    }
    const m = this.memo[key];
    return { state: m?.state ?? '', options: m?.options ?? [], live: false };
  }

  private setError(message: string) {
    if (!this.nodes.error) return;
    setText(this.nodes.error, message);
    this.nodes.error.hidden = !message;
  }

  private resize?: ResizeObserver;
  private mapRooms: MapRoom[] = [];
  private calib?: Calibration;

  private readMapRooms(rooms: Room[]) {
    const cam = this.data?.states[`camera.${this.object}_map`];
    const raw = cam?.attributes.rooms as Record<string, { room_id: number; name?: string; icon?: string; x: number; y: number; x0: number; y0: number; x1: number; y1: number }> | undefined;
    this.calib = calibration(cam?.attributes.calibration_points);
    const names = new Map(rooms.map((r) => [r.id, r]));
    this.mapRooms = raw ? Object.values(raw).filter((r) => Number.isFinite(r.x)).map((r) => ({
      id: r.room_id, name: names.get(r.room_id)?.name ?? r.name ?? `Room ${r.room_id}`, icon: names.get(r.room_id)?.icon ?? r.icon ?? 'mdi:floor-plan',
      x: r.x, y: r.y, x0: Math.min(r.x0, r.x1), x1: Math.max(r.x0, r.x1), y0: Math.min(r.y0, r.y1), y1: Math.max(r.y0, r.y1),
    })) : [];
  }

  private layoutMap() {
    const box = this.nodes.mapBox;
    const img = this.nodes.map as HTMLImageElement;
    if (!box || !img.naturalWidth || this.tab !== 'map') return;
    const cw = box.clientWidth, ch = box.clientHeight;
    if (!cw || !ch) return;
    let bx = 0, by = 0, bw = img.naturalWidth, bh = img.naturalHeight;
    if (this.calib && this.mapRooms.length) {
      const pts = this.mapRooms.flatMap((r) => [this.calib!.toImage(r.x0, r.y0), this.calib!.toImage(r.x1, r.y1)]);
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const pad = 18;
      bx = Math.max(0, Math.min(...xs) - pad); by = Math.max(0, Math.min(...ys) - pad);
      bw = Math.min(img.naturalWidth, Math.max(...xs) + pad) - bx; bh = Math.min(img.naturalHeight, Math.max(...ys) + pad) - by;
    }
    const k = Math.min(cw / bw, ch / bh);
    const ox = (cw - bw * k) / 2 - bx * k, oy = (ch - bh * k) / 2 - by * k;
    Object.assign(img.style, { width: `${img.naturalWidth * k}px`, height: `${img.naturalHeight * k}px`, left: `${ox}px`, top: `${oy}px` });
    this.mapScale = { k, ox, oy };
    for (const r of this.mapRooms) {
      const pin = this.roomPins.get(r.id);
      if (!pin || !this.calib) continue;
      const p = this.calib.toImage(r.x, r.y);
      pin.style.left = `${ox + p.x * k}px`;
      pin.style.top = `${oy + p.y * k}px`;
    }
  }
  private mapScale?: { k: number; ox: number; oy: number };

  private pickAt(e: MouseEvent) {
    if (!this.calib || !this.mapScale || this.nodes.card.classList.contains('locked')) return;
    const rect = this.nodes.mapBox.getBoundingClientRect();
    const ix = (e.clientX - rect.left - this.mapScale.ox) / this.mapScale.k;
    const iy = (e.clientY - rect.top - this.mapScale.oy) / this.mapScale.k;
    const v = this.calib.toVacuum(ix, iy);
    const hit = this.mapRooms.filter((r) => v.x >= r.x0 && v.x <= r.x1 && v.y >= r.y0 && v.y <= r.y1)
      .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
    if (!hit) return;
    this.toggleRoom(hit.id);
  }

  private toggleRoom(id: number) {
    if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id);
    this.update();
  }

  private geo: { rooms?: Room[]; camRooms?: unknown; calib?: unknown } = {};
  private roomsRaw: unknown = undefined;
  private parsedRooms: Room[] = [];

  private renderRooms(rooms: Room[], current: string, locked: boolean, running: boolean) {
    const cam = this.data?.states[`camera.${this.object}_map`];
    const geometry = rooms !== this.geo.rooms || cam?.attributes.rooms !== this.geo.camRooms || cam?.attributes.calibration_points !== this.geo.calib;
    if (geometry) {
      this.geo = { rooms, camRooms: cam?.attributes.rooms, calib: cam?.attributes.calibration_points };
      this.readMapRooms(rooms);
    }

    const pinList = this.mapRooms.length && this.calib ? this.mapRooms : [];
    const pinIds = new Set(pinList.map((r) => r.id));
    for (const [id, pin] of this.roomPins) if (!pinIds.has(id)) { pin.remove(); this.roomPins.delete(id); }

    const effectiveRooms = rooms.length ? rooms : this.mapRooms.map((r) => ({ id: r.id, name: r.name, icon: r.icon }));
    const pillIds = new Set(effectiveRooms.map((r) => r.id));
    for (const [id, pill] of this.roomPills) if (!pillIds.has(id)) { pill.remove(); this.roomPills.delete(id); }
    for (const id of [...this.selected]) if (!pillIds.has(id)) this.selected.delete(id);

    for (const room of pinList) {
      let pin = this.roomPins.get(room.id);
      if (!pin) {
        pin = el('button', 'pin');
        pin.type = 'button';
        const dot = el('span', 'pin-dot');
        dot.innerHTML = '<svg viewBox="3 3 18 18" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" fill="currentColor"/></svg>';
        pin.append(dot, el('span', 'pin-label', room.name));
        pin.addEventListener('click', () => this.toggleRoom(room.id));
        this.nodes.pins.append(pin);
        this.roomPins.set(room.id, pin);
      }
      const on = this.selected.has(room.id);
      pin.classList.toggle('selected', on);
      pin.classList.toggle('here', !!current && current === room.name);
      setAttr(pin, 'aria-pressed', String(on));
      setAttr(pin, 'aria-label', `${room.name}${on ? ', selected' : ''}`);
      pin.disabled = locked;
    }

    for (const room of effectiveRooms) {
      let pill = this.roomPills.get(room.id);
      if (!pill) {
        pill = el('button', 'room');
        pill.type = 'button';
        pill.append(icon(room.icon || 'mdi:floor-plan'), el('span', '', room.name));
        pill.addEventListener('click', () => this.toggleRoom(room.id));
        this.nodes.roomPills.append(pill);
        this.roomPills.set(room.id, pill);
      }
      const on = this.selected.has(room.id);
      pill.classList.toggle('selected', on);
      pill.classList.toggle('here', !!current && current === room.name);
      setAttr(pill, 'aria-pressed', String(on));
      pill.disabled = locked;
    }

    // While the robot is out the rooms are locked, so the row gives its height to the map.
    this.nodes.roomsBlock.hidden = !effectiveRooms.length || running;
    this.nodes.card.classList.toggle('locked', locked);
    if (geometry) this.layoutMap();
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    const n = this.nodes;
    const vac = this.e('vacuum');
    const state = vac?.state ?? 'unavailable';
    const battery = Number.parseFloat(this.e('sensor', 'battery_level')?.state ?? vac?.attributes.battery_level ?? '');
    const charging = this.e('binary_sensor', 'charging_state')?.state === 'on';
    const current = this.e('sensor', 'current_room')?.state ?? '';
    const running = state === 'cleaning' || state === 'returning';
    const paused = state === 'paused';
    const live = connected(this.data);
    const offline = state === 'unavailable';
    const dockAct = this.dockActivity();

    // Auto-switch to Map when a cleaning task starts or is running (unless the user explicitly picked another tab during this run).
    if (running && !this.wasRunning) {
      this.chosenTab = undefined;
      this.tab = 'map';
    } else if (!running && this.chosenTab) {
      this.tab = this.chosenTab;
    } else if (running && !this.chosenTab) {
      this.tab = 'map';
    }
    this.wasRunning = running;

    setText(n.name, this.config.name || 'Robot vacuum');
    const where = state === 'cleaning' && current && current !== 'unknown' ? ` · ${current}` : '';
    const dockInStatus = state === 'docked'
      ? (dockAct.drying ? ` · Drying mop${Number.isFinite(dockAct.dryPct) ? ` (${Math.round(dockAct.dryPct)}%)` : ''}`
        : dockAct.washing ? ' · Washing mop'
        : dockAct.emptying ? ' · Emptying bin' : '')
      : '';
    setText(n.status, !live ? 'Unavailable' : (STATUS[state] ?? readable(state)) + where + dockInStatus);
    setText(n.battery, Number.isFinite(battery) ? `${Math.round(battery)}%${charging ? ' ⚡' : ''}` : '');
    n.battery.hidden = !Number.isFinite(battery);

    const cam = this.data.states[`camera.${this.object}_map`];
    const pic: string = cam?.attributes.entity_picture ?? '';
    const src = !pic ? '' : pic.startsWith('data:') ? pic : `${pic}${pic.includes('?') ? '&' : '?'}t=${encodeURIComponent(cam!.state)}`;
    if (src !== this.mapSrc) { this.mapSrc = src; (n.map as HTMLImageElement).src = src || ''; }
    n.map.hidden = !src;
    n.mapEmpty.hidden = !!src;

    const area = this.e('sensor', 'cleaned_area')?.state;
    const time = this.e('sensor', 'cleaning_time')?.state;
    const bits = running || paused ? [area && area !== 'unknown' ? `${area} m²` : '', time && time !== 'unknown' ? `${time} min` : ''].filter(Boolean) : [];
    setText(n.progress, bits.join(' · '));
    n.progress.hidden = !bits.length;

    const raw = vac?.attributes.rooms;
    if (raw !== this.roomsRaw) { this.roomsRaw = raw; this.parsedRooms = parseRooms(raw); }
    const rooms = this.parsedRooms.length ? this.parsedRooms : this.mapRooms.map((r) => ({ id: r.id, name: r.name, icon: r.icon }));
    this.renderRooms(this.parsedRooms, current, running || this.busy, running);
    const picked = rooms.filter((r) => this.selected.has(r.id)).map((r) => r.name);
    const here = current && current !== 'unknown' ? current : '';
    const hint = state === 'cleaning' ? (here ? `Cleaning ${here}` : 'Cleaning')
      : state === 'returning' ? 'Heading home'
      : paused ? 'Paused'
      : picked.length ? picked.join(', ')
      : rooms.length ? 'Tap rooms to clean' : '';
    setText(n.roomsHint, hint);
    n.roomsHint.hidden = !hint;
    n.clear.hidden = !picked.length;

    const modeSel = this.select('cleaning_mode');
    const mode = modeSel.state;
    // Options of an unavailable select are unknown: keep every mode on screen, greyed out, rather than an empty row.
    const known = modeSel.options;
    const modeOk = modeSel.live;
    for (const [value, b] of this.modeButtons) {
      b.hidden = known.length > 0 && !known.includes(value);
      b.classList.toggle('selected', mode === value);
      setAttr(b, 'aria-checked', String(mode === value));
      b.disabled = running || this.busy || !live || offline || !modeOk;
    }

    setText(n.modeNote, running ? 'Locked while cleaning' : '');
    const out = state === 'cleaning' || paused || state === 'returning';
    const stat = (key: string, value: string | undefined, suffix = '') => {
      const node = this.statNodes[key];
      const ok = !!value && value !== 'unknown' && value !== 'unavailable';
      node.box.hidden = !ok;
      if (ok) setText(node.value, `${value}${suffix}`);
      return ok;
    };
    const anyStat = [stat('room', here), stat('area', area, ' m²'), stat('time', time, ' min')].some(Boolean);
    n.stats.hidden = !(out && anyStat);

    const sweeps = mode !== 'mopping';
    const mops = mode !== 'sweeping';
    for (const st of SETTINGS) {
      const b = this.settingButtons.get(st.key)!;
      const sel = this.select(st.key);
      const opts = sel.options;
      const i = opts.indexOf(sel.state);
      const modeKnown = MODES.some((m) => m.value === mode);
      const relevant = !modeKnown || (st.key === 'suction_level' ? sweeps : st.key === 'mop_pad_humidity' ? mops : true);
      b.hidden = !relevant;
      const value = i >= 0 ? (st.names[opts[i]] ?? opts[i].replace(/_/g, ' ')) : '–';
      setText(b.querySelector('.setting-value')!, value);
      const bars = b.querySelector('.bars') as HTMLElement;
      const steps = opts.length || Object.keys(st.names).length;
      if (bars.childElementCount !== steps) bars.replaceChildren(...Array.from({ length: steps }, () => el('i')));
      [...bars.children].forEach((bar, k) => bar.classList.toggle('on', k <= i));
      const isOpen = this.openSetting === st.key && !b.hidden;
      b.classList.toggle('open', isOpen);
      setAttr(b, 'aria-expanded', String(isOpen));
      setAttr(b, 'aria-label', `${st.label}: ${value}. Tap to choose`);
      b.disabled = this.busy || !live || offline || !sel.live;
    }
    n.settings.hidden = [...this.settingButtons.values()].every((b) => b.hidden);

    const openSpec = SETTINGS.find((s) => s.key === this.openSetting);
    const openEnt = openSpec ? this.select(openSpec.key) : undefined;
    const openOpts = openEnt?.live ? openEnt.options : [];
    const drawerVisible = !!openSpec && !this.settingButtons.get(openSpec.key)?.hidden && openOpts.length > 0 && !offline && live;
    n.drawer.hidden = !drawerVisible;
    if (drawerVisible && openSpec && openEnt) {
      const key = `${openSpec.key}|${openOpts.join(',')}|${openEnt.state}|${this.busy}`;
      setChildren(n.drawer, key, () => openOpts.map((opt) => {
        const label = openSpec.names[opt] ?? opt.replace(/_/g, ' ');
        const btn = el('button', `opt${openEnt.state === opt ? ' selected' : ''}`, label);
        btn.type = 'button';
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(openEnt.state === opt));
        btn.disabled = this.busy;
        btn.addEventListener('click', () => void this.setSetting(openSpec.key, opt));
        return btn;
      }));
    }

    const dockStateText = dockAct.drying
      ? `Drying${Number.isFinite(dockAct.dryPct) ? ` · ${Math.round(dockAct.dryPct)}%` : ''}${Number.isFinite(dockAct.dryLeft) && dockAct.dryLeft > 0 ? ` · ${Math.round(dockAct.dryLeft)} min` : ''}`
      : dockAct.washing ? 'Washing mop'
      : dockAct.emptying ? 'Emptying bin'
      : dockAct.base && !/^(?:idle|none|unknown|unavailable|complete)$/i.test(dockAct.base) ? readable(dockAct.base)
      : 'Ready';
    setText(n.dockState, dockStateText);
    n.dockState.classList.toggle('active', dockAct.drying || dockAct.washing || dockAct.emptying);

    const showDryBar = dockAct.drying && Number.isFinite(dockAct.dryPct);
    n.dockProgress.hidden = !showDryBar;
    if (showDryBar) {
      setStyleProp(n.dockProgressFill, 'width', `${Math.max(0, Math.min(100, dockAct.dryPct))}%`);
    }

    const alerts: { glyph: string; text: string }[] = [];
    const checkTank = (suffix: string, label: string, glyph: string) => {
      const val = this.e('sensor', suffix)?.state;
      if (val && !OK_STATUS.test(val.trim())) alerts.push({ glyph, text: `${label}: ${readable(val)}` });
    };
    checkTank('clean_water_tank_status', 'Clean water', 'mdi:water-alert-outline');
    checkTank('dirty_water_tank_status', 'Dirty water', 'mdi:water-remove-outline');
    checkTank('dust_bag_status', 'Dust bag', 'mdi:delete-alert-outline');
    checkTank('detergent_status', 'Detergent', 'mdi:bottle-tonic-outline');
    checkTank('low_water_warning', 'Water', 'mdi:water-off-outline');

    const alertKey = alerts.map((a) => `${a.glyph}:${a.text}`).join('|');
    n.dockAlerts.hidden = !alerts.length;
    setChildren(n.dockAlerts, alertKey, () => alerts.map((a) => {
      const chip = el('span', 'dock-alert');
      chip.append(icon(a.glyph), el('span', '', a.text));
      return chip;
    }));

    let anyDockAction = false;
    for (const spec of DOCK_ACTIONS) {
      const b = this.dockButtons.get(spec.key)!;
      const active = spec.key === 'dry' ? dockAct.drying : spec.key === 'wash' ? dockAct.washing : dockAct.emptying;
      const ent = this.resolveCandidate(this.config[spec.configKey], active ? spec.activeCandidates : spec.idleCandidates);
      if (ent) anyDockAction = true;
      const label = active ? spec.activeLabel : spec.label;
      const glyph = active ? spec.activeGlyph : spec.glyph;
      setChildren(b, `${glyph}|${label}`, () => [icon(glyph), el('span', '', label)]);
      b.classList.toggle('active', active);
      setAttr(b, 'aria-pressed', String(active));
      b.disabled = this.busy || !live || offline || running || !ent;
      if (!ent) setAttr(b, 'title', `No ${spec.label.toLowerCase()} button entity found`);
      else b.removeAttribute('title');
    }

    let anyDockToggle = false;
    for (const tg of DOCK_TOGGLES) {
      const b = this.dockToggleButtons.get(tg.suffix)!;
      const ent = this.e('switch', tg.suffix);
      if (ent) anyDockToggle = true;
      const on = ent?.state === 'on';
      b.classList.toggle('on', on);
      setAttr(b, 'aria-pressed', String(on));
      b.disabled = this.busy || !live || offline || !ent || ent.state === 'unavailable';
    }

    const hasDockSection = anyDockAction || anyDockToggle || alerts.length > 0 || !!this.e('sensor', 'self_wash_base_status');
    // A robot without a dock integration has no dock panel; otherwise every control shows, disabled when it can't be used.
    n.dockPanel.hidden = !hasDockSection;

    this.tabButtons.get('map')!.classList.toggle('active', running || paused);
    this.tabButtons.get('vacuum')!.classList.toggle('active', dockAct.drying || dockAct.washing || dockAct.emptying || alerts.length > 0);
    this.applyTab();

    const primary = n.primary as HTMLButtonElement;
    const label = state === 'cleaning' ? 'Pause' : paused ? 'Resume' : state === 'returning' ? 'Heading home' : this.selected.size
      ? `Clean ${this.selected.size} room${this.selected.size > 1 ? 's' : ''}` : 'Clean all';
    const glyph = state === 'cleaning' ? 'mdi:pause' : state === 'returning' ? 'mdi:home-import-outline' : 'mdi:play';
    setChildren(primary, `${glyph} ${label}`, () => [icon(glyph), el('span', '', label)]);
    primary.disabled = this.busy || !live || offline || state === 'returning';
    primary.classList.toggle('pause', state === 'cleaning');

    // Dock sends the robot home; it is only offered while the robot is out (or unreachable), and says it stops the clean.
    const homeBtn = n.dock as HTMLButtonElement;
    const homeLabel = state === 'cleaning' || paused ? 'Stop & dock' : 'Dock';
    setChildren(homeBtn, homeLabel, () => [icon('mdi:home-import-outline'), el('span', '', homeLabel)]);
    homeBtn.hidden = state === 'docked' || state === 'returning';
    homeBtn.disabled = this.busy || !live || offline;
    n.actions.classList.toggle('solo', homeBtn.hidden);

    const report = this.e('sensor', 'error')?.state.trim();
    const issue = report && !/^(?:no[ _-]?errors?|none|ok|0|unknown|unavailable)$/i.test(report)
      ? readable(report)
      : '';
    setChildren(n.issue, issue, () => issue ? [icon(issueIcon(issue)), el('span', '', issue)] : []);
    n.issue.hidden = !issue;
  }
}

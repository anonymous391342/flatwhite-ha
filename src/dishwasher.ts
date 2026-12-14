import { el, icon, button, connected, emitError, loadPrefs, savePrefs, setChildren, setText, type Hass, type Entity } from './types';
import { SWITCH_CSS } from './appliance-switch';
import css from './dishwasher.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { photo as photoUrl, bindPhoto } from './photos';
import { MIELE_STATE, STATE, RUNNING, num, clamp, parseDate, titleCase, dotCss, textField } from './miele';
import { DISHWASHER_PHASES, PHASE_CSS, phaseBar, phaseSegments, type PhaseSegment } from './phases';

/**
 * Dishwasher card for Home Connect (Bosch / Siemens / Neff) and Miele@home dishwashers:
 * live progress ring, finish time, door, programs, options, start and stop.
 * Miele dishwashers are status-only: Home Assistant's Miele integration exposes no start/stop.
 * For Miele, the footer shows rinse aid (from a helper) and salt.
 */
export interface DishwasherConfig {
  type?: string;
  /** "miele" for Miele@home, "home_connect" (default) for Bosch / Siemens / Neff. */
  brand?: 'home_connect' | 'miele';
  /**
   * home_connect: entity prefix, e.g. "dishwasher" for sensor.dishwasher_operation_state.
   * miele: base entity name, e.g. "kitchen_dishwasher" for sensor.kitchen_dishwasher_state and sensor.kitchen_dishwasher_programme.
   */
  prefix: string;
  name?: string;
  /** Brand shown under the name, e.g. "Miele". */
  maker?: string;
  /** Model shown under the name, e.g. "G7310". */
  model?: string;
}

const PROGRAMS: Record<string, string> = {
  intensiv_70: 'Intensive 70°', auto_2: 'Auto', eco_50: 'Eco 50°', pre_rinse: 'Pre-rinse',
  quick_65: 'Quick 65°', quick_45: 'Quick 45°', machine_care: 'Machine care', glas_40: 'Glass 40°', night_wash: 'Silence',
};
const OPTIONS: [string, string, string][] = [
  ['extra_dry', 'Extra dry', 'mdi:weather-sunny'],
  ['vario_speed', 'Speed+', 'mdi:fast-forward'],
  ['intensive_zone', 'Intensive zone', 'mdi:arrow-collapse-down'],
  ['hygiene', 'Hygiene+', 'mdi:shield-check-outline'],
];
const CONFIRM_MS = 4000;
/** Short rinse programmes that leave the machine empty, so there is nothing to unload when they finish. */
const NO_UNLOAD_PROGRAMS = new Set(['quick_power_wash']);
/** Miele runs longer than this (elapsed + remaining, in minutes) are taken to include the Intensive zone. */
const INTENSIVE_ZONE_MIN_TOTAL = 240;

/** Dishwasher consumables: green at 60% and above, yellow from 30% to below 60%, red below 30%. */
function levelOf(v: number) {
  if (!Number.isFinite(v)) return 'unknown';
  if (v >= 60) return 'ok';
  if (v >= 30) return 'low';
  return 'empty';
}

export function programName(option: string) {
  const key = option.replace(/^.*_program_/, '');
  return PROGRAMS[key] ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

type Get = (entityId: string) => Entity | undefined;

/** What the card needs, normalised so the same UI works for both brands. */
interface Snapshot {
  op: string;
  programs: string[];
  selected: string;
  active: string;
  progress: number; // 0-100, NaN when unknown
  finish?: Date;
  minutesLeft?: number;
  door: 'open' | 'closed' | 'locked' | '';
  remote: boolean;
  controls: boolean; // false = status only, hide programs, options and start/stop
  /** A short rinse run that leaves the machine empty, so there is nothing to unload. */
  rinseOnly?: boolean;
  /** Current programme phase, e.g. "drying". Miele only, empty when idle or unknown. */
  phase?: string;
  /** Miele only: Intensive zone, from the Live Activity automation's helper (decided in the first minutes of a run),
   * else inferred from a run longer than INTENSIVE_ZONE_MIN_TOTAL. */
  intensiveZone?: boolean;
  /** Miele only: the programme's steps for the phase bar, [] when idle. */
  phases?: PhaseSegment[];
}

function homeConnect(get: Get, p: string): Snapshot {
  const id = (domain: string, suffix: string) => `${domain}.${p}_${suffix}`;
  const op = get(id('sensor', 'operation_state'))?.state ?? 'unavailable';
  const selected = get(id('select', 'selected_program'));
  const activeRaw = get(id('select', 'active_program'))?.state ?? '';
  const running = RUNNING.has(op);
  const raw = num(get(id('sensor', 'program_progress'))?.state);
  const door = get(id('sensor', 'door'))?.state;
  return {
    op,
    programs: (selected?.attributes.options as string[] | undefined) ?? [],
    selected: selected?.state ?? '',
    active: activeRaw === 'unknown' ? '' : activeRaw,
    progress: Number.isFinite(raw) ? clamp(raw) : running ? 0 : op === 'finished' ? 100 : NaN,
    finish: parseDate(get(id('sensor', 'program_finish_time'))?.state),
    door: door === 'open' || door === 'closed' || door === 'locked' ? door : '',
    remote: get(id('binary_sensor', 'remote_start'))?.state === 'on',
    controls: true,
  };
}

function miele(get: Get, p: string): Snapshot {
  const st = get(`sensor.${p}_state`)?.state ?? 'unavailable';
  const op = MIELE_STATE[st] ?? st;
  const prog = get(`sensor.${p}_programme`)?.state ?? '';
  const program = prog === 'no_program' || prog === 'unknown' ? '' : prog;
  const running = RUNNING.has(op);
  // The sensors report minutes (e.g. "252 min"), so no conversion is needed.
  const remaining = num(get(`sensor.${p}_remaining_time`)?.state);
  const elapsed = num(get(`sensor.${p}_elapsed_time`)?.state);
  const hasTimes = Number.isFinite(remaining) && Number.isFinite(elapsed) && elapsed + remaining > 0;
  const door = get(`binary_sensor.${p}_door`);
  const phaseRaw = get(`sensor.${p}_programme_phase`)?.state ?? '';
  const phase = running && phaseRaw !== 'unknown' && phaseRaw !== 'no_program' ? phaseRaw : '';
  const zone = get(DISHWASHER_PHASES.zone!)?.state;
  const finish = parseDate(get(`sensor.${p}_finish`)?.state);
  const since = get(`sensor.${p}_programme_phase`)?.last_changed;
  return {
    op,
    phase,
    programs: [],
    selected: '',
    active: running ? program : '',
    progress: hasTimes ? clamp((elapsed / (elapsed + remaining)) * 100) : running ? 0 : op === 'finished' ? 100 : NaN,
    finish,
    minutesLeft: Number.isFinite(remaining) ? remaining : undefined,
    door: door?.state === 'on' ? 'open' : door?.state === 'off' ? 'closed' : '',
    remote: get(`binary_sensor.${p}_mobile_start`)?.state === 'on',
    controls: false,
    rinseOnly: NO_UNLOAD_PROGRAMS.has(program) && elapsed < 15,
    intensiveZone: running && (zone === 'on' || zone === 'off' ? zone === 'on' : hasTimes && elapsed + remaining > INTENSIVE_ZONE_MIN_TOTAL),
    phases: running
      ? phaseSegments(DISHWASHER_PHASES, get, {
        programme: program, phase, phaseSince: since ? new Date(since) : undefined,
        elapsed: Number.isFinite(elapsed) ? elapsed : 0, finish,
      })
      : [],
  };
}

export class FlatwhiteDishwasherCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: DishwasherConfig = { prefix: '' };
  private data?: Hass;
  private prefs: Record<string, string> = {};
  private nodes: Record<string, HTMLElement> = {};
  private optionButtons: { key: string; button: HTMLButtonElement }[] = [];
  private consumableNodes: { key: string; item: HTMLElement; dot: HTMLElement }[] = [];
  private inputs: Record<string, HTMLInputElement> = {};
  private drawPhases?: (segments: PhaseSegment[]) => void;
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  private busy = false;
  /** Running, or finished and waiting to be unloaded: the Appliances card's switch marks the dishwasher with a dot. */
  active = false;
  private confirmStop = 0;
  private confirmTimer?: ReturnType<typeof setTimeout>;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: DishwasherConfig) {
    if (!config.prefix) throw new Error('Set the dishwasher entity prefix, e.g. "dishwasher".');
    this.config = { ...config };
    this.prefs = loadPrefs(this.key);
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  disconnectedCallback() { if (this.confirmTimer) clearTimeout(this.confirmTimer); }
  getCardSize() { return 5; }
  getGridOptions() { return { columns: 12, rows: 4, min_columns: 6, min_rows: 3 }; }

  private get key() { return 'flatwhite-dishwasher:' + this.config.prefix; }

  private get imageScale() {
    const v = Number(this.prefs.size);
    return Number.isFinite(v) && v > 0 ? Math.min(150, Math.max(50, v)) / 100 : 1;
  }
  private eid(domain: string, suffix: string) { return `${domain}.${this.config.prefix}_${suffix}`; }
  private e(domain: string, suffix: string): Entity | undefined { return this.data?.states[this.eid(domain, suffix)]; }

  private read(): Snapshot {
    const get: Get = (id) => this.data?.states[id];
    return this.config.brand === 'miele'
      ? miele(get, this.config.prefix)
      : homeConnect(get, this.config.prefix);
  }

  private applyAppearance() {
    const card = this.nodes.card;
    if (!card) return;
    const dark = this.getAttribute('appearance') === 'dark';
    card.classList.toggle('dark', dark);
    card.classList.toggle('light', !dark);
  }

  private build() {
    if (this.nodes.card || !this.config.prefix) return;
    const style = el('style');
    style.textContent = css + glass + dotCss('dishwasher') + `.dishwasher.miele { grid-template-rows: auto minmax(100px, 1fr) auto auto; }` + PHASE_CSS + SWITCH_CSS;
    const card = el('article', 'dishwasher light');
    this.nodes.card = card;

    const head = el('header');
    const ring = el('div', 'ring');
    ring.setAttribute('role', 'img');
    this.nodes.ring = ring;
    const ringIcon = el('span', 'ring-icon');
    const dishIcon = icon('mdi:dishwasher');
    dishIcon.classList.add('dish-icon');
    const doneIcon = icon('mdi:check');
    doneIcon.classList.add('done-icon');
    ringIcon.append(dishIcon, doneIcon);
    this.nodes.percent = el('span', 'ring-percent');
    ring.append(ringIcon, this.nodes.percent);
    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.maker = el('p', 'maker');
    this.nodes.status = el('p', 'status');
    this.nodes.detail = el('p', 'detail');
    this.nodes.salt = el('p', 'supply-warning');
    this.nodes.rinseAid = el('p', 'supply-warning rinse');
    this.nodes.salt.hidden = this.nodes.rinseAid.hidden = true;
    titles.append(this.nodes.name, this.nodes.maker, this.nodes.status, this.nodes.detail, this.nodes.salt, this.nodes.rinseAid);
    this.nodes.door = el('span', 'chip');
    this.nodes.settings = button('Machine settings', 'mdi:dots-horizontal', () => this.openSettings(), 'icon-button settings');
    head.append(ring, titles, this.nodes.settings, this.nodes.door);

    const stage = el('div', 'stage');
    const product = el('img', 'product');
    const glyph = el('span', 'product-fallback');
    glyph.append(icon('mdi:dishwasher'));
    bindPhoto(product, photoUrl('dishwasher.webp'), glyph);
    this.nodes.product = product;
    product.alt = '';
    stage.append(product, glyph);

    // Miele: programme steps under the photo while a programme runs.
    const bar = phaseBar();
    this.drawPhases = bar.draw;
    this.nodes.phases = bar.root;

    this.nodes.programs = el('div', 'programs');
    this.nodes.programs.setAttribute('role', 'radiogroup');
    this.nodes.programs.setAttribute('aria-label', 'Program');

    const options = el('div', 'options');
    for (const [key, label, glyphName] of OPTIONS) {
      const b = el('button', 'option');
      b.type = 'button';
      b.append(icon(glyphName), el('span', '', label));
      b.addEventListener('click', () => {
        const on = this.e('switch', key)?.state === 'on';
        void this.call('switch', on ? 'turn_off' : 'turn_on', { entity_id: this.eid('switch', key) });
      });
      this.optionButtons.push({ key, button: b });
      options.append(b);
    }
    this.nodes.options = options;

    const actions = el('div', 'actions');
    this.nodes.actions = actions;
    this.nodes.start = el('button', 'primary');
    (this.nodes.start as HTMLButtonElement).type = 'button';
    this.nodes.start.addEventListener('click', () => void this.start());
    this.nodes.stop = el('button', 'secondary');
    (this.nodes.stop as HTMLButtonElement).type = 'button';
    this.nodes.stop.addEventListener('click', () => void this.stop());
    actions.append(this.nodes.start, this.nodes.stop);

    // Miele footer: rinse aid and salt, each with a coloured dot. Labels only, no values.
    const footer = el('footer', 'consumables');
    footer.setAttribute('aria-label', 'Consumables');
    for (const key of ['rinse', 'salt']) {
      const item = el('span', 'consumable');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      item.append(dot, el('span', '', key === 'rinse' ? 'Rinse aid' : 'Salt'));
      footer.append(item);
      this.consumableNodes.push({ key, item, dot });
    }
    this.nodes.footer = footer;

    this.nodes.error = el('p', 'error');
    this.nodes.error.setAttribute('role', 'alert');
    this.nodes.error.hidden = true;

    // Settings sheet: name, brand and model, saved per browser.
    const sheet = el('dialog') as HTMLDialogElement;
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Machine settings');
    const sheetHeader = el('div', 'sheet-header');
    sheetHeader.append(
      el('h3', '', 'Machine settings'),
      button('Close settings', 'mdi:close', () => this.sheet?.close()),
    );
    sheet.append(sheetHeader);
    const add = (key: string, label: string, placeholder: string) => {
      const f = textField(label, this.prefs[key] ?? '', placeholder, (v) => this.setPref(key, v));
      this.inputs[key] = f.input;
      sheet.append(f.label);
    };
    add('name', 'Name', this.config.name || 'Dishwasher');
    add('maker', 'Brand', this.config.maker || 'e.g. Miele');
    add('model', 'Model', this.config.model || 'e.g. G7310');
    const sizeLabel = el('label');
    sizeLabel.append(el('span', '', 'Image size'));
    const sizeRange = el('input') as HTMLInputElement;
    sizeRange.type = 'range';
    sizeRange.min = '50';
    sizeRange.max = '150';
    sizeRange.step = '5';
    sizeRange.setAttribute('aria-label', 'Image size');
    sizeRange.addEventListener('input', () => this.setPref('size', sizeRange.value));
    this.sizeInput = sizeRange;
    sizeLabel.append(sizeRange);
    sheet.append(sizeLabel);
    sheet.append(el('p', 'sheet-note', 'Saved in this browser. Leave a field empty to use the default.'));
    sheet.addEventListener('click', (e) => {
      const r = sheet.getBoundingClientRect();
      const m = e as MouseEvent;
      if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) sheet.close();
    });

    card.append(head, stage, this.nodes.phases, this.nodes.programs, options, actions, footer, this.nodes.error, sheet);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
  }

  /**
   * The Appliances card's switch (appliance.ts), in the header in place of the settings button, with this card's door
   * chip moved to the footer, between the two consumables (rinse aid and salt); undefined takes the switch out and puts the chip back.
   */
  mountSwitch(node: HTMLElement | undefined) {
    this.build();
    const head = this.nodes.settings?.parentElement;
    const chip = this.nodes.door;
    const foot = this.nodes.footer;
    if (!head || !chip || !foot) return;
    if (node) {
      head.insertBefore(node, this.nodes.settings);
      // A Home Connect dishwasher shows its programs instead of a footer, so there the chip stays in the header.
      if (this.config.brand !== 'home_connect') {
        const first = foot.firstElementChild;
        if (first) first.after(chip);
        else foot.append(chip);
      }
    } else {
      head.append(chip);
      head.querySelector(':scope > .appliance-switch')?.remove();
    }
  }

  /** Opens the Machine settings sheet (also from the Appliances card's switch). */
  openSettings() {
    for (const [key, input] of Object.entries(this.inputs)) input.value = this.prefs[key] ?? '';
    if (this.sizeInput) this.sizeInput.value = String(Math.round(this.imageScale * 100));
    this.sheet?.showModal();
  }

  private setPref(key: string, value: string) {
    if (value) this.prefs[key] = value;
    else delete this.prefs[key];
    savePrefs(this.key, this.prefs);
    this.update();
  }

  private async call(domain: string, service: string, data: Record<string, unknown>) {
    if (this.busy || !this.data) return;
    this.busy = true;
    this.setError('');
    this.update();
    try {
      await this.data.callService(domain, service, data);
    } catch (err) {
      const message = `The dishwasher didn't respond: ${(err as Error)?.message || 'try again'}`;
      this.setError(message);
      emitError(this, message);
    } finally {
      this.busy = false;
      this.update();
    }
  }

  private selected() { return this.e('select', 'selected_program')?.state ?? ''; }

  private start() {
    const program = this.selected();
    if (!program || program === 'unknown') { this.setError('Pick a program first.'); return; }
    return this.call('select', 'select_option', { entity_id: this.eid('select', 'active_program'), option: program });
  }

  private stop() {
    if (Date.now() - this.confirmStop > CONFIRM_MS) {
      this.confirmStop = Date.now();
      if (this.confirmTimer) clearTimeout(this.confirmTimer);
      this.confirmTimer = setTimeout(() => { this.confirmStop = 0; this.update(); }, CONFIRM_MS);
      this.update();
      return;
    }
    this.confirmStop = 0;
    return this.call('button', 'press', { entity_id: this.eid('button', 'stop_program') });
  }

  private setError(message: string) {
    if (!this.nodes.error) return;
    setText(this.nodes.error, message);
    this.nodes.error.hidden = !message;
  }

  /**
   * Miele consumables. Rinse aid comes from the helper input_number.<prefix>_rinse_aid_stored,
   * which an automation updates at the end of each cycle. Without a helper value, the live
   * sensor is used only when the machine is idle, because it reads 100% during a run.
   */
  private updateConsumables(running: boolean) {
    const p = this.config.prefix;
    const stored = num(this.data?.states[`input_number.${p}_rinse_aid_stored`]?.state);
    const live = num(this.data?.states[`sensor.${p}_rinse_aid_level`]?.state);
    const salt = num(this.data?.states[`sensor.${p}_salt_level`]?.state);
    const rinse = Number.isFinite(stored) ? stored : running ? NaN : live;
    // Salt: the sensor reports 3 when the salt is full, so 3 is green and any other value is yellow.
    // No salt reading (the machine is offline): a grey dot, not a yellow one.
    const levels: Record<string, string> = { rinse: levelOf(rinse), salt: !Number.isFinite(salt) ? 'unknown' : salt === 3 ? 'ok' : 'low' };
    for (const c of this.consumableNodes) c.dot.dataset.level = levels[c.key];
  }

  private update() {
    if (!this.nodes.card || !this.data) return;
    const n = this.nodes;
    const s = this.read();
    const live = connected(this.data);
    const running = RUNNING.has(s.op);
    this.active = running || s.op === 'finished';
    const current = running && s.active && s.active !== 'unknown' ? s.active : s.selected;

    setText(n.name, this.prefs.name || this.config.name || 'Dishwasher');
    const maker = [this.prefs.maker || this.config.maker, this.prefs.model || this.config.model].filter(Boolean).join(' ');
    setText(n.maker, maker);
    n.maker.hidden = !maker;
    n.card.dataset.state = s.op;
    setText(n.status, [
      // Without Home Assistant the state is stale; with it, an unavailable machine is offline (Home Connect
      // dishwashers drop off Wi-Fi when switched off).
      !live ? 'Unavailable' : running && s.phase ? DISHWASHER_PHASES.labels[DISHWASHER_PHASES.map[s.phase]] ?? titleCase(s.phase) : STATE[s.op] ?? (s.op === 'unavailable' ? 'Offline' : s.op),
      running && s.active ? programName(s.active) : '',
      running && s.intensiveZone ? 'Intensive zone' : '',
    ].filter(Boolean).join(' · '));

    const minutes = s.finish
      ? Math.max(0, Math.round((s.finish.getTime() - Date.now()) / 60000))
      : s.minutesLeft !== undefined ? Math.max(0, Math.round(s.minutesLeft)) : undefined;
    let detail = '';
    if (running && minutes !== undefined) {
      const at = s.finish
        ? ` · done at ${new Intl.DateTimeFormat(this.data.locale?.language || navigator.language, { hour: '2-digit', minute: '2-digit' }).format(s.finish)}`
        : '';
      detail = `${minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`} left${at}`;
    } else if (s.op === 'finished') detail = s.rinseOnly ? '' : 'Ready to unload';
    else if (s.controls && !running && !s.remote && s.op !== 'unavailable') {
      detail = 'Turn on Remote Start on the dishwasher to start it from here';
    }
    setText(n.detail, detail);
    n.detail.hidden = !detail;

    // Home Connect reports refill warnings as enum event sensors (present / confirmed / off).
    for (const [node, suffixes, label] of [
      [n.salt, ['salt_nearly_empty', 'salt_lack', 'program_blocked_salt_lack'], 'Salt'],
      [n.rinseAid, ['rinse_aid_nearly_empty', 'rinse_aid_lack'], 'Rinse aid'],
    ] as const) {
      // Only an active warning is shown. Home Connect marks every entity unavailable whenever the
      // dishwasher drops off Wi-Fi, which many do when switched off, so "unavailable" isn't news.
      const active = suffixes.some(suffix => ['present', 'confirmed'].includes(this.e('sensor', suffix)?.state ?? ''));
      const message = active ? `${label} needs refilling` : '';
      setText(node, message);
      node.hidden = !message;
    }

    const pct = Number.isNaN(s.progress) ? 0 : s.progress;
    n.ring.style.setProperty('--p', String(pct));
    n.ring.classList.toggle('show-percent', running && !Number.isNaN(s.progress));
    // Miele: no percentage ring while running, the phase bar shows progress. Home Connect has no phase bar, so it keeps the ring.
    // Both keep the green check for a finished run.
    n.ring.hidden = s.op !== 'finished' && !(running && !s.phases?.length);
    setText(n.percent, `${Math.round(pct)}%`);
    n.ring.setAttribute('aria-label', running ? `${Math.round(pct)}% done` : STATE[s.op] ?? s.op);
    n.product.style.zoom = String(this.imageScale);
    this.drawPhases?.(s.phases ?? []);

    setText(n.door, s.door === 'open' ? 'Door open' : s.door === 'locked' ? 'Locked' : s.door === 'closed' ? 'Door closed' : '');
    n.door.hidden = !n.door.textContent;

    // Miele: consumables footer. Home Connect: program chips and controls.
    n.footer.hidden = s.controls;
    n.card.classList.toggle('miele', !s.controls);
    if (!s.controls) this.updateConsumables(running);

    n.programs.hidden = !s.controls || !s.programs.length;
    n.options.hidden = !s.controls;
    n.actions.hidden = !s.controls;
    if (s.controls) {
      const sig = s.programs.join('|');
      if (n.programs.dataset.sig !== sig) {
        n.programs.dataset.sig = sig;
        n.programs.replaceChildren(...s.programs.map((p) => {
          const b = el('button', 'program', programName(p));
          b.type = 'button';
          b.dataset.option = p;
          b.setAttribute('role', 'radio');
          b.addEventListener('click', () => void this.call('select', 'select_option', { entity_id: this.eid('select', 'selected_program'), option: p }));
          return b;
        }));
      }
      for (const b of n.programs.querySelectorAll<HTMLButtonElement>('.program')) {
        const on = b.dataset.option === current;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', String(on));
        b.disabled = running || this.busy || !live;
      }

      for (const { key, button } of this.optionButtons) {
        const sw = this.e('switch', key);
        button.hidden = !sw;
        const on = sw?.state === 'on';
        button.classList.toggle('selected', on);
        button.setAttribute('aria-pressed', String(on));
        button.disabled = running || this.busy || !live || !sw || sw.state === 'unavailable';
      }

      const startBtn = n.start as HTMLButtonElement;
      const startLabel = running ? (s.op === 'pause' ? 'Paused' : 'Running') : 'Start';
      setChildren(startBtn, startLabel, () => [icon(running ? 'mdi:progress-clock' : 'mdi:play'), el('span', '', startLabel)]);
      startBtn.disabled = running || this.busy || !live || !s.remote || s.door === 'open' || s.op === 'unavailable';

      const confirming = Date.now() - this.confirmStop < CONFIRM_MS;
      const stopBtn = n.stop as HTMLButtonElement;
      const stopLabel = confirming ? 'Tap to stop' : 'Stop';
      setChildren(stopBtn, stopLabel, () => [icon('mdi:stop'), el('span', '', stopLabel)]);
      stopBtn.classList.toggle('confirm', confirming);
      stopBtn.disabled = !running || this.busy || !live;
    }
  }
}

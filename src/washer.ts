import { el, setText, icon, button, connected, loadPrefs, savePrefs, type Hass, type Entity } from './types';
import { SWITCH_CSS } from './appliance-switch';
import css from './washer.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import { photo as photoUrl, bindPhoto } from './photos';
import { MIELE_STATE, STATE, RUNNING, num, clamp, parseDate, titleCase, dotCss, textField } from './miele';
import { WASHER_PHASES, PHASE_CSS, phaseBar, phaseSegments, type PhaseSegment } from './phases';

/**
 * Washing machine card for Miele@home. Status only: the Miele integration has no start control,
 * and "Add laundry" can't be triggered remotely. Footer dots show the two TwinDos detergent levels.
 */
export interface WasherConfig {
  type?: string;
  /** Base entity name, e.g. "bathroom_washing_machine" for sensor.bathroom_washing_machine_state. */
  prefix: string;
  name?: string;
  /** Brand shown under the name, e.g. "Miele". */
  maker?: string;
  /** Model shown under the name, e.g. "W1". */
  model?: string;
}

const DETERGENT_SLOTS = [
  { key: 'd1', level: 'twindos_1_level', fallback: 'TwinDos 1' },
  { key: 'd2', level: 'twindos_2_level', fallback: 'TwinDos 2' },
] as const;
const DETERGENT_SUGGESTIONS = ['TwinDos 1', 'TwinDos 2', 'Ultra Phase 1', 'Ultra Phase 2'];

/** Red below 21%, yellow from 21% to below 50%, green from 50%. */
function levelOf(v: number) {
  if (!Number.isFinite(v)) return 'unknown';
  if (v >= 50) return 'ok';
  if (v >= 21) return 'low';
  return 'empty';
}
const LEVEL_TEXT: Record<string, string> = { ok: 'OK', low: 'Getting low', empty: 'Refill', unknown: 'Unknown' };

type Get = (id: string) => Entity | undefined;

interface Snapshot {
  op: string;
  program: string;
  phase: string;
  progress: number; // 0-100, NaN when unknown
  minutesLeft?: number;
  finish?: Date;
  door: 'open' | 'closed' | '';
  problem: boolean;
  /** The programme's steps for the phase bar, [] when idle. */
  phases: PhaseSegment[];
}

function read(get: Get, p: string): Snapshot {
  const st = get(`sensor.${p}_state`)?.state ?? 'unavailable';
  const op = MIELE_STATE[st] ?? st;
  const prog = get(`sensor.${p}_programme`)?.state ?? '';
  const program = prog === 'no_program' || prog === 'unknown' ? '' : prog;
  const phase = get(`sensor.${p}_programme_phase`)?.state ?? '';
  const running = RUNNING.has(op);
  // Remaining and elapsed are reported in minutes.
  const remaining = num(get(`sensor.${p}_remaining_time`)?.state);
  const elapsed = num(get(`sensor.${p}_elapsed_time`)?.state);
  const hasTimes = Number.isFinite(remaining) && Number.isFinite(elapsed) && elapsed + remaining > 0;
  const door = get(`binary_sensor.${p}_door`)?.state;
  const finish = parseDate(get(`sensor.${p}_finish`)?.state);
  const since = get(`sensor.${p}_programme_phase`)?.last_changed;
  return {
    op,
    program,
    phase: phase === 'unknown' || phase === 'no_program' ? '' : phase,
    progress: hasTimes ? clamp((elapsed / (elapsed + remaining)) * 100) : running ? 0 : op === 'finished' ? 100 : NaN,
    minutesLeft: Number.isFinite(remaining) ? remaining : undefined,
    finish,
    door: door === 'on' ? 'open' : door === 'off' ? 'closed' : '',
    problem: get(`binary_sensor.${p}_problem`)?.state === 'on',
    // Also after the programme ends while Anti-crease runs (Miele reports it as finished), until the door is opened.
    phases: running || (op === 'finished' && phase === 'anti_crease')
      ? phaseSegments(WASHER_PHASES, get, {
        programme: program, phase, phaseSince: since ? new Date(since) : undefined,
        elapsed: Number.isFinite(elapsed) ? elapsed : 0, finish,
      })
      : [],
  };
}

export class FlatwhiteWasherCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: WasherConfig = { prefix: '' };
  private data?: Hass;
  private prefs: Record<string, string> = {};
  private nodes: Record<string, HTMLElement> = {};
  private dots: { key: string; level: string; dot: HTMLElement; text: HTMLElement; item: HTMLElement; fallback: string }[] = [];
  private inputs: Record<string, HTMLInputElement> = {};
  private drawPhases?: (segments: PhaseSegment[], endText?: string) => void;
  private sheet?: HTMLDialogElement;
  private sizeInput?: HTMLInputElement;
  /** Running, or finished and waiting to be unloaded: the Appliances card's switch marks the washer with a dot. */
  active = false;

  static get observedAttributes() { return ['appearance']; }
  attributeChangedCallback() { this.applyAppearance(); }

  setConfig(config: WasherConfig) {
    if (!config.prefix) throw new Error('Set the washing machine entity prefix, e.g. "bathroom_washing_machine".');
    this.config = { ...config };
    this.prefs = loadPrefs(this.key);
    this.build();
    this.update();
  }
  set hass(value: Hass) { this.data = value; this.update(); }
  get hass() { return this.data as Hass; }
  connectedCallback() { this.build(); this.update(); }
  getCardSize() { return 5; }
  getGridOptions() { return { columns: 12, rows: 4, min_columns: 6, min_rows: 3 }; }

  private get key() { return 'flatwhite-washer:' + this.config.prefix; }

  private get imageScale() {
    const v = Number(this.prefs.size);
    return Number.isFinite(v) && v > 0 ? Math.min(150, Math.max(50, v)) / 100 : 1;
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
    style.textContent = css + glass + dotCss('washer') + PHASE_CSS + `.washer { grid-template-rows: auto minmax(96px, 1fr) auto auto; }` + SWITCH_CSS;
    const card = el('article', 'washer light');
    this.nodes.card = card;

    const header = el('header');
    const ring = el('div', 'ring');
    ring.setAttribute('role', 'img');
    this.nodes.ring = ring;
    const ringIcon = el('span', 'ring-icon');
    const washIcon = icon('mdi:washing-machine');
    washIcon.classList.add('wash-icon');
    const doneIcon = icon('mdi:check');
    doneIcon.classList.add('done-icon');
    ringIcon.append(washIcon, doneIcon);
    ring.append(ringIcon);

    const titles = el('div', 'titles');
    this.nodes.name = el('h2');
    this.nodes.maker = el('p', 'maker');
    this.nodes.status = el('p', 'status');
    this.nodes.status.setAttribute('role', 'status');
    this.nodes.detail = el('p', 'detail');
    titles.append(this.nodes.name, this.nodes.maker, this.nodes.status, this.nodes.detail);

    this.nodes.chip = el('span', 'chip');
    this.nodes.settings = button('Machine settings', 'mdi:dots-horizontal', () => this.openSettings(), 'icon-button settings');
    header.append(ring, titles, this.nodes.settings, this.nodes.chip);

    const stage = el('div', 'stage');
    const product = el('img', 'product');
    product.alt = '';
    const glyph = el('span', 'product-fallback');
    glyph.append(icon('mdi:washing-machine'));
    bindPhoto(product, photoUrl('washing-machine.webp'), glyph);
    this.nodes.product = product;
    stage.append(product, glyph);

    // Programme steps under the photo while a programme runs.
    const bar = phaseBar();
    this.drawPhases = bar.draw;
    this.nodes.phases = bar.root;

    const footer = el('footer', 'consumables');
    this.nodes.footer = footer;
    footer.setAttribute('aria-label', 'Detergent');
    for (const slot of DETERGENT_SLOTS) {
      const item = el('span', 'consumable');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      const text = el('span', '', slot.fallback);
      item.append(dot, text);
      footer.append(item);
      this.dots.push({ key: slot.key, level: slot.level, dot, text, item, fallback: slot.fallback });
    }

    // Settings sheet
    const sheet = el('dialog') as HTMLDialogElement;
    this.sheet = sheet;
    sheet.setAttribute('aria-label', 'Machine settings');
    const sheetHeader = el('div', 'sheet-header');
    sheetHeader.append(
      el('h3', '', 'Machine settings'),
      button('Close settings', 'mdi:close', () => this.sheet?.close()),
    );
    sheet.append(sheetHeader);

    const list = el('datalist') as HTMLDataListElement;
    list.id = 'washer-detergents';
    for (const d of DETERGENT_SUGGESTIONS) {
      const o = el('option') as HTMLOptionElement;
      o.value = d;
      list.append(o);
    }
    sheet.append(list);

    const add = (key: string, label: string, placeholder: string, dl?: HTMLDataListElement) => {
      const f = textField(label, this.prefs[key] ?? '', placeholder, (v) => this.setPref(key, v), dl);
      this.inputs[key] = f.input;
      sheet.append(f.label);
    };
    add('name', 'Name', this.config.name || 'Washing machine');
    add('maker', 'Brand', this.config.maker || 'e.g. Miele');
    add('model', 'Model', this.config.model || 'e.g. W1');
    add('d1', 'TwinDos 1 detergent', 'TwinDos 1', list);
    add('d2', 'TwinDos 2 detergent', 'TwinDos 2', list);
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
    sheet.append(el('p', 'sheet-note', 'Saved on this browser. Leave a field empty to use the default.'));

    sheet.addEventListener('click', (e) => {
      const r = sheet.getBoundingClientRect();
      const m = e as MouseEvent;
      if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) sheet.close();
    });

    card.append(header, stage, this.nodes.phases, footer, sheet);
    this.root.replaceChildren(style, card);
    this.applyAppearance();
  }

  /**
   * The Appliances card's switch (appliance.ts), in the header in place of the settings button, with this card's door
   * chip moved to the footer, between the two TwinDos levels; undefined takes the switch out and puts the chip back.
   */
  mountSwitch(node: HTMLElement | undefined) {
    this.build();
    const head = this.nodes.settings?.parentElement;
    const chip = this.nodes.chip;
    const foot = this.nodes.footer;
    if (!head || !chip || !foot) return;
    if (node) {
      head.insertBefore(node, this.nodes.settings);
      const first = foot.firstElementChild;
      if (first) first.after(chip);
      else foot.append(chip);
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

  private update() {
    if (!this.nodes.card || !this.data || !this.config.prefix) return;
    const n = this.nodes;
    const p = this.config.prefix;
    const s = read((id) => this.data?.states[id], p);
    const live = connected(this.data);
    const running = RUNNING.has(s.op);
    this.active = running || s.op === 'finished';

    setText(n.name, this.prefs.name || this.config.name || 'Washing machine');
    const maker = [this.prefs.maker || this.config.maker, this.prefs.model || this.config.model].filter(Boolean).join(' ');
    setText(n.maker, maker);
    n.maker.hidden = !maker;
    n.card.dataset.state = s.op;

    // Without Home Assistant the state is stale; with it, an unavailable machine is offline.
    const label = !live ? 'Unavailable' : s.op === 'unavailable' ? 'Offline' : STATE[s.op] ?? titleCase(s.op);
    // While running, the status names the current step ("Rinsing · Cottons"), like the dishwasher card; the detail line
    // below then only has the time, so the step is not shown twice. Paused or delayed keeps its own word.
    const step = s.op === 'run' && s.phase ? WASHER_PHASES.labels[WASHER_PHASES.map[s.phase]] ?? titleCase(s.phase) : '';
    setText(n.status, [live && step ? step : label, running && s.program ? titleCase(s.program) : ''].filter(Boolean).join(' · '));

    const minutes = s.finish
      ? Math.max(0, Math.round((s.finish.getTime() - Date.now()) / 60000))
      : s.minutesLeft !== undefined ? Math.max(0, Math.round(s.minutesLeft)) : undefined;
    const parts: string[] = [];
    if (running && minutes !== undefined) {
      const left = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`;
      const at = s.finish
        ? ` · done at ${new Intl.DateTimeFormat(this.data.locale?.language || navigator.language, { hour: '2-digit', minute: '2-digit' }).format(s.finish)}`
        : '';
      parts.push(`${left} left${at}`);
    } else if (s.op === 'finished') parts.push('Ready to unload');
    else if (s.problem) parts.push('Check the machine');
    setText(n.detail, parts.join(' · '));
    n.detail.hidden = !parts.length;

    // The ring only shows the green check of a finished run; while running the phase bar shows progress.
    n.ring.setAttribute('aria-label', label);
    n.ring.hidden = s.op !== 'finished';
    n.product.style.zoom = String(this.imageScale);
    this.drawPhases?.(s.phases, WASHER_PHASES.tail?.endText);

    const chip = s.problem ? 'Check the machine' : s.door === 'open' ? 'Door open' : s.door === 'closed' ? 'Door closed' : '';
    setText(n.chip, chip);
    n.chip.hidden = !chip;
    n.chip.classList.toggle('warn', s.problem);

    for (const d of this.dots) {
      const level = levelOf(num(this.data.states[`sensor.${p}_${d.level}`]?.state));
      const text = this.prefs[d.key] || d.fallback;
      d.dot.dataset.level = level;
      setText(d.text, text);
      d.item.title = `${text}: ${LEVEL_TEXT[level]}`;
    }
  }
}

import { el, icon, button, loadPrefs, savePrefs, setAttr } from './types';
import type { Hass } from './types';
import { FlatwhiteDishwasherCard, type DishwasherConfig } from './dishwasher';
import { FlatwhiteWasherCard, type WasherConfig } from './washer';
export { SWITCH_CSS } from './appliance-switch';

export type ApplianceKind = 'dishwasher' | 'washer';

/** Set by the home card: both machines, each with its own card's settings. */
export interface ApplianceConfig {
  dishwasher: DishwasherConfig;
  washer: WasherConfig;
}

/** What a card must offer to carry the appliance switch in its title bar (the dishwasher and washer cards do). */
export interface SwitchHost extends HTMLElement {
  /** Puts the switch in the card's header in place of its own settings button; undefined takes it out again. */
  mountSwitch(node: HTMLElement | undefined): void;
  /** Opens the card's Machine settings sheet. */
  openSettings(): void;
  /** True while the machine runs, or has finished and waits to be unloaded: the switch marks it with a dot. */
  readonly active: boolean;
}

/** The last machine picked on the switch, kept in the browser. */
const PREFS_KEY = 'flatwhite-appliance';

const KINDS: { kind: ApplianceKind; name: string; glyph: string }[] = [
  { kind: 'dishwasher', name: 'Dishwasher', glyph: 'mdi:dishwasher' },
  { kind: 'washer', name: 'Washing machine', glyph: 'mdi:washing-machine' },
];


/**
 * Appliances: the dishwasher and the washing machine in one card, with a switch in the title bar. Each machine keeps
 * its own card (programs, progress, door, consumables, settings); this card holds both and shows one at a time.
 *
 * Which one shows: the one you picked, until a machine starts or stops; then the one running (or waiting to be
 * unloaded), if only one is. With neither running it stays on the last one picked.
 */
export class FlatwhiteApplianceCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  readonly dishwasher = new FlatwhiteDishwasherCard();
  readonly washer = new FlatwhiteWasherCard();
  private data?: Hass;
  private switch?: HTMLElement;
  private tabs: { kind: ApplianceKind; button: HTMLButtonElement }[] = [];
  private shown?: ApplianceKind;
  /** Picked on the switch; cleared when a machine starts or stops, so the busy one comes forward. */
  private chosen?: ApplianceKind;
  private activeKey?: string;

  static get observedAttributes() {
    return ['appearance'];
  }
  /** Home's light or dark goes on to both cards. */
  attributeChangedCallback() {
    const value = this.getAttribute('appearance');
    for (const card of [this.dishwasher, this.washer]) {
      if (value === null) card.removeAttribute('appearance');
      else if (card.getAttribute('appearance') !== value) card.setAttribute('appearance', value);
    }
  }

  setConfig(config: ApplianceConfig) {
    this.dishwasher.setConfig(config.dishwasher);
    this.washer.setConfig(config.washer);
    this.build();
    this.refresh();
  }

  set hass(value: Hass) {
    this.data = value;
    this.dishwasher.hass = value;
    this.washer.hass = value;
    this.refresh();
  }
  get hass() {
    return this.data as Hass;
  }

  getCardSize() {
    return 5;
  }
  getGridOptions() {
    return { columns: 12, rows: 4, min_columns: 6, min_rows: 3 };
  }

  private card(kind: ApplianceKind): SwitchHost {
    return kind === 'dishwasher' ? this.dishwasher : this.washer;
  }

  private build() {
    if (this.switch) return;
    const style = el('style');
    style.textContent = ':host { display: block; height: 100%; } [hidden] { display: none !important; }';
    this.root.append(style, this.dishwasher, this.washer);

    const sw = el('div', 'appliance-switch');
    sw.setAttribute('role', 'group');
    sw.setAttribute('aria-label', 'Appliance');
    const settings = button('Machine settings', 'mdi:dots-horizontal', () => this.shown && this.card(this.shown).openSettings(), 'settings-tab');
    sw.append(settings);
    this.tabs = KINDS.map(({ kind, name, glyph }) => {
      const b = el('button', 'tab');
      b.type = 'button';
      b.title = name;
      b.setAttribute('aria-label', `Show the ${name.toLowerCase()}`);
      const dot = el('span', 'run');
      dot.setAttribute('aria-hidden', 'true');
      b.append(icon(glyph), dot);
      b.addEventListener('click', () => this.select(kind));
      sw.append(b);
      return { kind, button: b };
    });
    this.switch = sw;
    // The pointer on this card keeps the settings button open while the switch moves between the two machines' cards.
    this.addEventListener('pointerenter', () => sw.toggleAttribute('data-hover', true));
    this.addEventListener('pointerleave', () => sw.removeAttribute('data-hover'));
  }

  /** Shows this machine, and keeps it until a machine starts or stops (also used by the overview's capsules). */
  select(kind: ApplianceKind) {
    this.chosen = kind;
    savePrefs(PREFS_KEY, { shown: kind });
    this.show(kind);
  }

  private refresh() {
    if (!this.switch) return;
    const active = KINDS.filter(({ kind }) => this.card(kind).active).map(({ kind }) => kind);
    const key = active.join();
    if (this.activeKey !== undefined && key !== this.activeKey) this.chosen = undefined;
    this.activeKey = key;
    const saved = loadPrefs(PREFS_KEY).shown as ApplianceKind | undefined;
    const kind =
      this.chosen ?? (active.length === 1 ? active[0] : undefined) ?? this.shown ?? (saved === 'washer' || saved === 'dishwasher' ? saved : 'dishwasher');
    this.show(kind);
    for (const t of this.tabs) t.button.classList.toggle('active', active.includes(t.kind));
  }

  private show(kind: ApplianceKind) {
    if (!this.switch) return;
    for (const { kind: k } of KINDS) this.card(k).hidden = k !== kind;
    if (this.shown !== kind) {
      if (this.shown) this.card(this.shown).mountSwitch(undefined);
      this.card(kind).mountSwitch(this.switch);
      this.shown = kind;
    }
    for (const t of this.tabs) {
      const selected = t.kind === kind;
      t.button.classList.toggle('selected', selected);
      setAttr(t.button, 'aria-pressed', String(selected));
    }
  }
}

import { el, setText, connected, type Hass } from './types';
import { FlatwhiteClimateCard, type ClimateConfig, type ClimateRoom } from './climate-card';
import { absHumidity, absFromDewPoint, dewPoint, num, validateClimateConfig, mountFrame, applyTheme, meterOffline, offlineTag, showOffline, OFFLINE_CSS, type Frame } from './climate-data';
import css from './coffee.css' with { type: 'text' };
import glass from './glass.css' with { type: 'text' };
import advisor from './climate-advisor.css' with { type: 'text' };

/** The bars run from 0 to this many grams of water per cubic metre. */
const AH_SCALE = 20;

type Dot = 'good' | 'warn' | 'high' | 'none';
interface Advice {
  /** Short advice shown on the card. */
  text: string;
  dot: Dot;
}
interface Air {
  row: HTMLElement;
  fill: HTMLElement;
  value: HTMLElement;
}
interface RoomNodes {
  room: ClimateRoom;
  block: HTMLElement;
  tag: HTMLElement;
  dot: HTMLElement;
  meta: HTMLElement;
  verdict: HTMLElement;
  inside: Air;
  outside: Air;
  dewLine: HTMLElement;
}

/**
 * Whether to air now, from CO2 and humidity indoors against the absolute humidity outside.
 * The text says what to do; the dot says how much attention it needs.
 */
function advise(co2: number, rh: number, inAH: number, outAH: number): Advice {
  if (!Number.isFinite(outAH)) return { text: '—', dot: 'none' };
  const wantAir = (Number.isFinite(co2) && co2 >= 1000) || (Number.isFinite(rh) && rh > 55);
  if (!wantAir) return { text: 'No need to air', dot: 'good' };
  if (!Number.isFinite(inAH)) return { text: 'Air when you can', dot: 'warn' };
  if (outAH < inAH - 0.5) return { text: 'Open window', dot: 'warn' };
  return { text: 'Keep closed', dot: 'none' };
}

/**
 * Window advisor. For each room it compares the water content of the indoor air with the
 * outdoor air (absolute humidity, g/m³), shows whether to air, and checks for condensation.
 *
 * The condensation check is an estimate. Without window sensors it uses the outdoor
 * temperature as the coldest surface, and marks the room when the indoor dew point reaches it.
 *
 * Read-only. Needs `outdoor:` (a weather entity) in the `climate:` block.
 */
export class FlatwhiteClimateAdvisorCard extends HTMLElement {
  private root = this.attachShadow({ mode: 'open' });
  private config: ClimateConfig = { rooms: [] };
  private data?: Hass;
  private frame?: Frame;
  private rows: RoomNodes[] = [];
  private timer?: ReturnType<typeof setInterval>;

  setConfig(config: ClimateConfig) {
    this.config = validateClimateConfig(config);
    this.mount();
    this.build();
    this.update();
  }

  set hass(value: Hass) {
    this.data = value;
    this.mount();
    this.update();
  }
  get hass() {
    return this.data as Hass;
  }

  connectedCallback() {
    this.mount();
    this.update();
    if (!this.timer) this.timer = setInterval(() => this.update(), 30_000);
  }
  disconnectedCallback() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  getCardSize() {
    return 6;
  }
  getGridOptions() {
    return { columns: 12, rows: 6, min_columns: 6, min_rows: 4 };
  }

  static getStubConfig(hass: Hass): ClimateConfig {
    return FlatwhiteClimateCard.getStubConfig(hass);
  }

  private mount() {
    if (this.frame) return;
    this.frame = mountFrame(this.root, css + glass + advisor + OFFLINE_CSS, 'advisor-list');
  }

  private air(label: string): Air {
    const row = el('div', 'air-row');
    const name = el('span', '', label);
    const track = el('span', 'air-track');
    const fill = el('span', 'air-fill');
    track.append(fill);
    const value = el('span', 'air-value', '—');
    row.append(name, track, value);
    return { row, fill, value };
  }

  private build() {
    this.frame!.body.replaceChildren();
    this.rows = this.config.rooms.map((room) => {
      const block = el('article', 'advisor-room');
      const top = el('div', 'advisor-top');
      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');
      const meta = el('span', 'advisor-meta', '');
      const name = el('span', 'advisor-name', room.name);
      const tag = offlineTag(room);
      name.append(tag);
      top.append(dot, name, meta);
      const verdict = el('div', 'advisor-verdict');
      const inside = this.air('Inside');
      const outside = this.air('Outside');
      const dewLine = el('div', 'advisor-dew', '');
      block.append(top, verdict, inside.row, outside.row, dewLine);
      this.frame!.body.append(block);
      return { room, block, tag, dot, meta, verdict, inside, outside, dewLine };
    });
  }

  private paint(air: Air, ah: number) {
    const ok = Number.isFinite(ah);
    air.fill.style.width = `${ok ? Math.min(100, (ah / AH_SCALE) * 100) : 0}%`;
    setText(air.value, ok ? `${ah.toFixed(1)} g/m³` : '—');
  }

  private update() {
    if (!this.frame) return;
    const h = this.data;
    const online = connected(h);
    applyTheme(this.frame, h, this.getAttribute('appearance'), this.config.style === 'glass');
    setText(this.frame.title, this.config.name || 'Window advisor');

    const read = (id?: string) => (id && online ? num(h?.states[id]?.state) : NaN);
    const outdoor = this.config.outdoor ? h?.states[this.config.outdoor] : undefined;
    const outT = online ? Number(outdoor?.attributes.temperature) : NaN;
    const outTd = online ? Number(outdoor?.attributes.dew_point) : NaN;
    const outAH = Number.isFinite(outT) && Number.isFinite(outTd) ? absFromDewPoint(outT, outTd) : NaN;

    for (const { room, tag, dot, meta, verdict, inside, outside, dewLine } of this.rows) {
      const offline = meterOffline(h, room);
      showOffline(tag, offline);
      const t = read(room.temperature);
      const rh = read(room.humidity);
      const co2 = read(room.co2);
      const hasAir = Number.isFinite(t) && Number.isFinite(rh);
      const inAH = hasAir ? absHumidity(t, rh) : NaN;
      const inTd = hasAir ? dewPoint(t, rh) : NaN;

      setText(meta, [Number.isFinite(t) ? `${t.toFixed(1)} °C` : '', Number.isFinite(rh) ? `${Math.round(rh)} %` : '']
        .filter(Boolean)
        .join(' · '));
      this.paint(inside, inAH);
      this.paint(outside, outAH);

      // With the room's meter offline there is nothing indoors to judge, so no advice (not "No need to air").
      const advice: Advice = offline ? { text: '—', dot: 'none' } : advise(co2, rh, inAH, outAH);
      setText(verdict, advice.text);

      // The dew point is a numeric check; a dew point at or above the outdoor temperature marks the room red.
      const margin = outT - inTd;
      const risk = Number.isFinite(margin) && margin <= 0;
      dot.dataset.state = risk ? 'high' : advice.dot;
      if (!Number.isFinite(outT)) setText(dewLine, 'Set outdoor: to a weather entity.');
      else if (Number.isFinite(inTd)) setText(dewLine, `Dew point ${inTd.toFixed(1)} °C · outside ${outT.toFixed(1)} °C`);
      else setText(dewLine, `Outside ${outT.toFixed(1)} °C`);
    }
  }
}

import { el, setText, setChildren, setStyleProp, type Entity } from './types';

/**
 * Programme phases as a segmented bar under a Miele card's photo: one segment per step, finished steps filled,
 * the current step filling toward its predicted end, the next ones empty. Same model as the PushWard Live Activity
 * automations ("Dishwasher - PushWard Live Activity", "Washing machine - PushWard Live Activity"):
 *  - Step lengths come from a learned store, an input_text holding JSON like {"eco":[0,95,32,103]}: minutes per step
 *    in a fixed step order, per programme, 0 = step not used. The "... - Learn phase durations" automations write it
 *    at the end of every normal run (a running average), so the bar gets better with each run.
 *  - Programmes not learned yet use a built-in fallback: fixed minutes for one programme, otherwise proportions.
 *  - The current step ends at Miele's finish time minus the steps still to come, so a longer run (Intensive zone,
 *    salt regeneration) stretches the step that is running, as the machine itself does.
 */
export interface PhaseModel {
  /** Step keys in machine order, e.g. ['pre_dishwash', 'main_dishwash', 'rinse', 'drying']. */
  steps: string[];
  labels: Record<string, string>;
  /** Miele phase -> step (e.g. final_rinse -> rinse). Phases not listed keep the bar where it was. */
  map: Record<string, string>;
  /** input_text holding the learned minutes. */
  store: string;
  /** Optional input_boolean: when on, "<programme>_zone" is used if it has been learned. */
  zone?: string;
  /** Optional temperature sensor: timings are learned per "<programme>_<temperature>"; a temperature not learned yet
   *  uses the average of the programme's other temperatures. */
  temperature?: string;
  /** Fallback when a programme is not learned: fixed minutes for some programmes (same length as `steps`)... */
  fixed: Record<string, number[]>;
  /** ...and proportions of the total run for all the others. */
  fractions: number[];
  /** Optional last step after the programme itself, not learned, with a fixed length (the washer's Anti-crease: it
   *  starts when the programme ends and the machine turns itself off after 30 minutes). */
  tail?: { key: string; label: string; minutes: number; endText: string };
}

export const DISHWASHER_PHASES: PhaseModel = {
  steps: ['pre_dishwash', 'main_dishwash', 'rinse', 'drying'],
  labels: { pre_dishwash: 'Pre-wash', main_dishwash: 'Main wash', rinse: 'Rinsing', drying: 'Drying' },
  map: { pre_dishwash: 'pre_dishwash', main_dishwash: 'main_dishwash', rinse: 'rinse', final_rinse: 'rinse', drying: 'drying' },
  store: 'input_text.dishwasher_phase_minutes',
  zone: 'input_boolean.dishwasher_intensive_zone',
  fixed: { eco: [0, 95, 32, 103] },
  fractions: [0.05, 0.38, 0.135, 0.435],
};

export const WASHER_PHASES: PhaseModel = {
  steps: ['main_wash', 'rinse', 'spin'],
  labels: { main_wash: 'Washing', rinse: 'Rinsing', spin: 'Spinning' },
  map: { pre_wash: 'main_wash', soak: 'main_wash', main_wash: 'main_wash', rinse: 'rinse', drain: 'spin', spin: 'spin', anti_crease: 'anti_crease' },
  store: 'input_text.washing_machine_phase_minutes',
  temperature: 'sensor.bathroom_washing_machine_target_temperature',
  fixed: { cottons: [113, 18, 19] },
  fractions: [0.71, 0.18, 0.11],
  tail: { key: 'anti_crease', label: 'Anti-crease', minutes: 30, endText: 'Machine turns off' },
};

export interface PhaseSegment {
  key: string; label: string; minutes: number; fill: number; state: 'done' | 'current' | 'next';
  /** The model's tail step (Anti-crease) is running: the programme is done, so it is drawn green like a finished step. */
  final?: boolean;
  /** Current step only: when it is predicted to end (ms since epoch). */
  end?: number;
}

/** Learned minutes for a programme (with the zone variant when it applies), or undefined. */
function learned(model: PhaseModel, get: (id: string) => Entity | undefined, programme: string) {
  let store: Record<string, number[]> = {};
  try { store = JSON.parse(get(model.store)?.state || '{}') || {}; } catch { store = {}; }
  const ok = (l?: number[]) => Array.isArray(l) && l.length === model.steps.length && l.some((m) => m > 0);
  const zone = model.zone && get(model.zone)?.state === 'on';
  if (zone && ok(store[`${programme}_zone`])) return store[`${programme}_zone`];
  if (model.temperature) {
    const t = Math.trunc(Number(get(model.temperature)?.state));
    if (Number.isFinite(t) && t >= 0 && ok(store[`${programme}_${t}`])) return store[`${programme}_${t}`];
    // A temperature not learned yet: the average of the programme's other temperatures.
    const others = Object.entries(store).filter(([k, l]) => k.startsWith(`${programme}_`) && ok(l)).map(([, l]) => l);
    if (others.length) return model.steps.map((_, i) => Math.round(others.reduce((a, l) => a + l[i], 0) / others.length));
  }
  return ok(store[programme]) ? store[programme] : undefined;
}

/**
 * The bar's segments for a running programme, or [] when there is nothing to show.
 * `phase` is Miele's raw phase, `phaseSince` when it started, `elapsed` minutes so far, `finish` Miele's finish time.
 */
export function phaseSegments(
  model: PhaseModel,
  get: (id: string) => Entity | undefined,
  run: { programme: string; phase: string; phaseSince?: Date; elapsed: number; finish?: Date; now?: number },
): PhaseSegment[] {
  if (!run.programme || !run.finish) return [];
  const now = run.now ?? Date.now();
  const finish = run.finish.getTime();
  const totalMin = Math.max(1, run.elapsed + (finish - now) / 60000);
  const learnt = learned(model, get, run.programme);
  let all = learnt ?? model.fixed[run.programme];
  if (!all) all = model.fractions.map((f) => Math.max(1, Math.round(f * totalMin)));
  const steps = model.steps.filter((_, i) => all[i] > 0);
  const minutes = all.filter((m) => m > 0);
  if (!steps.length) return [];
  const own = steps.length; // the programme's own steps; a tail step comes after them
  if (model.tail) { steps.push(model.tail.key); minutes.push(model.tail.minutes); }

  const step = model.map[run.phase];
  const idx = step && steps.includes(step) ? steps.indexOf(step) : -1;
  return steps.map((key, i) => {
    let fill = 0;
    if (idx < 0) fill = 0;
    else if (i < idx) fill = 1;
    else if (i === idx) {
      const isTail = i >= own;
      const later = minutes.slice(i + 1, own).reduce((a, b) => a + b, 0);
      const end = isTail
        ? (run.phaseSince?.getTime() ?? now) + minutes[i] * 60000
        : i === own - 1 ? finish : Math.max(finish - later * 60000, now + 60000);
      // final_rinse is the second half of Rinsing: its start is worked out backwards from the end, like the Live Activity.
      const start = run.phase === 'final_rinse' || !run.phaseSince
        ? end - minutes[i] * 60000
        : run.phaseSince.getTime();
      fill = end > start ? Math.max(0, Math.min(1, (now - start) / (end - start))) : 1;
      const label = isTail ? model.tail!.label : model.labels[key] ?? key;
      return { key, label, minutes: minutes[i], fill, state: 'current' as const, end, final: isTail };
    }
    const label = i >= own ? model.tail!.label : model.labels[key] ?? key;
    return { key, label, minutes: minutes[i], fill, state: i < idx ? 'done' as const : 'next' as const };
  });
}

export const PHASE_CSS = `
.phases { display: grid; gap: 6px; min-width: 0; }
/* Bars and labels share one grid (track and labels are display: contents), so every column is at least as wide as its
   label: no label is ever cut off, and each stays centred under its bar. */
.phase-grid { display: grid; grid-template-columns: var(--cols); column-gap: 4px; row-gap: 6px; }
.phase-track, .phase-labels { display: contents; }
.phase-seg { height: 6px; border-radius: 999px; background: var(--track); overflow: hidden; }
.phase-seg > i { display: block; height: 100%; width: calc(var(--f, 0) * 100%); background: rgba(140, 0, 20, .55); border-radius: inherit; transition: width .6s ease; }
/* Miele's red (#8c0014), partly see-through so the card's glass softens it; a lighter tint of it in dark mode. */
.dark .phase-seg > i { background: rgba(230, 95, 105, .55); }
/* Finished steps in green, like the Live Activity (#2ba84a), with the same see-through softening. */
.phase-seg[data-state="done"] > i, .phase-seg[data-final] > i { background: rgba(43, 168, 74, .6); }
.dark .phase-seg[data-state="done"] > i, .dark .phase-seg[data-final] > i { background: rgba(80, 200, 110, .55); }
.phase-labels span { padding: 0 6px 0 9px; white-space: nowrap; text-align: center; font-size: 11.5px; color: var(--muted); }
.phase-next { margin: 2px 0 0; text-align: center; font-size: 12.5px; font-weight: 600; color: var(--fg); font-variant-numeric: tabular-nums; }
.phase-labels span[data-state="current"] { color: var(--fg); font-weight: 650; }
`;

/** The bar's element; draw() updates it in place and hides it when there are no segments. */
export function phaseBar() {
  const root = el('div', 'phases');
  const track = el('div', 'phase-track');
  track.setAttribute('role', 'img');
  const labels = el('div', 'phase-labels');
  labels.setAttribute('aria-hidden', 'true');
  // Countdown to the end of the current step: "Rinsing starts in 12 min · 14:05", or "Done in ..." on the last step.
  const next = el('p', 'phase-next');
  const grid = el('div', 'phase-grid');
  grid.append(track, labels);
  root.append(grid, next);
  root.hidden = true;
  let countdown: { end: number; text: string } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    if (!countdown) return;
    const mins = Math.max(0, Math.ceil((countdown.end - Date.now()) / 60000));
    const left = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : mins <= 1 ? 'about a minute' : `${mins} min`;
    const at = new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', minute: '2-digit' }).format(new Date(countdown.end));
    setText(next, `${countdown.text} in ${left} · ${at}`);
  };
  const draw = (segments: PhaseSegment[], endText = 'Done') => {
    root.hidden = !segments.length;
    const current = segments.find((s) => s.state === 'current');
    const after = current ? segments[segments.indexOf(current) + 1] : undefined;
    countdown = current?.end
      ? { end: current.end, text: current.final ? endText : after ? `${after.label} starts` : 'Done' }
      : undefined;
    next.hidden = !countdown;
    // The countdown moves every minute even when Home Assistant sends no update.
    if (countdown && !timer) timer = setInterval(tick, 20000);
    if (!countdown && timer) { clearInterval(timer); timer = undefined; }
    tick();
    if (!segments.length) return;
    // Widths follow the step lengths, but a column is never narrower than its label (display only).
    const cols = segments.map((s) => `minmax(max-content, ${Math.max(s.minutes, 1)}fr)`).join(' ');
    setStyleProp(root, '--cols', cols);
    const sig = segments.map((s) => s.key).join('|');
    setChildren(track, sig, () => segments.map(() => { const seg = el('span', 'phase-seg'); seg.append(el('i')); return seg; }));
    setChildren(labels, sig, () => segments.map((s) => el('span', '', s.label)));
    segments.forEach((s, i) => {
      const seg = track.children[i] as HTMLElement;
      if (seg.dataset.state !== s.state) seg.dataset.state = s.state;
      if (s.final) seg.dataset.final = ''; else delete seg.dataset.final;
      setStyleProp(seg.firstElementChild as HTMLElement, '--f', s.fill.toFixed(3));
      const label = labels.children[i] as HTMLElement;
      if (label.dataset.state !== s.state) label.dataset.state = s.state;
    });
    const aria = current ? `Step ${segments.indexOf(current) + 1} of ${segments.length}: ${current.label}` : segments.map((s) => s.label).join(', ');
    if (track.getAttribute('aria-label') !== aria) track.setAttribute('aria-label', aria);
  };
  return { root, draw };
}

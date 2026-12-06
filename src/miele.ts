import { el } from './types';

/** Miele operation states mapped to the card's state names.
 * "in_use" and "program_ended" are confirmed from a live run. The others are still guesses until seen. */
export const MIELE_STATE: Record<string, string> = {
  off: 'inactive', on: 'ready', in_use: 'run', programmed: 'delayedstart', waiting_to_start: 'delayedstart',
  pause: 'pause', finished: 'finished', program_ended: 'finished', failure: 'error',
  action_required: 'actionrequired', aborting: 'aborting',
};

export const STATE: Record<string, string> = {
  inactive: 'Off', ready: 'Ready', delayedstart: 'Delayed start', run: 'Washing', pause: 'Paused',
  actionrequired: 'Needs attention', finished: 'Finished', error: 'Error', aborting: 'Stopping',
};

export const RUNNING = new Set(['run', 'pause', 'delayedstart', 'aborting']);

export const num = (v?: string) => (v === undefined || v === '' ? NaN : Number(v));
export const clamp = (n: number) => Math.max(0, Math.min(100, n));

export function parseDate(v?: string) {
  if (!v || Number.isFinite(Number(v))) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** "main_wash" -> "Main wash" */
export function titleCase(s: string) {
  return s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Footer dot palette and layout for a Miele card whose root element has the class `cls`. */
export function dotCss(cls: string) {
  return `
.${cls}.light { --fg: #202a36; --muted: #546170; --c-ok: #287941; --c-low: #d19a2e; --c-empty: #c62828; --c-idle: #546170; }
.${cls}.dark { --fg: #f6f8fb; --muted: #c0c9d7; --c-ok: #8bcb9a; --c-low: #e6c16d; --c-empty: #ff4d4d; --c-idle: #c0c9d7; }
.consumables { display: flex; justify-content: space-between; gap: 12px; margin: 0; font-size: 12px; color: var(--muted); }
.consumable { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.consumable .dot { height: 6px; width: 6px; border-radius: 50%; flex: none; background: var(--c-idle); }
.consumable .dot[data-level="ok"] { background: var(--c-ok); }
.consumable .dot[data-level="low"] { background: var(--c-low); }
.consumable .dot[data-level="empty"] { background: var(--c-empty); }
`;
}

/** A labelled text input for the settings sheet. onChange gets the trimmed value. */
export function textField(
  label: string,
  value: string,
  placeholder: string,
  onChange: (v: string) => void,
  list?: HTMLDataListElement,
) {
  const wrap = el('label');
  wrap.append(el('span', '', label));
  const input = el('input') as HTMLInputElement;
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  if (list) input.setAttribute('list', list.id);
  input.addEventListener('change', () => onChange(input.value.trim()));
  wrap.append(input);
  return { label: wrap, input };
}
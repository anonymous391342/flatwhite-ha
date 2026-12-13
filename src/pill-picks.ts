import type { Hass } from './types';

/**
 * Which maintenance rows also show as a pill in Happening now while they need attention. Saved in Home Assistant for
 * the signed-in user (its frontend user data), so every device shows the same picks. Until they are first saved, a
 * task's own `pill: true` decides.
 */
const KEY = 'flatwhite-maintenance-pills';

/** undefined: not read yet; null: never saved (each task's `pill` decides); else the picked rows' ids. */
let picks: string[] | null | undefined;
let reading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function set(next: string[] | null) {
  if (JSON.stringify(next) === JSON.stringify(picks)) return;
  picks = next;
  for (const f of listeners) f();
}

export function pillPicks() { return picks; }

/** Whether a row is picked; `fallback` (the task's `pill`) until picks were saved. */
export function picked(id: string, fallback: boolean) { return picks == null ? fallback : picks.includes(id); }

/** Called whenever the picks change (read from Home Assistant, or saved here). Returns the unsubscribe. */
export function onPillPicks(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** Reads the picks from Home Assistant; `again` reads even if they were read before (another device may have saved). */
export function readPillPicks(hass: Hass | undefined, again = false): Promise<void> {
  if (!hass?.callWS) return Promise.resolve();
  if (reading && !again) return reading;
  reading = hass.callWS({ type: 'frontend/get_user_data', key: KEY }).then(
    r => { const v = r?.value; set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null); },
    () => { if (picks === undefined) set(null); },
  );
  return reading;
}

export async function savePillPicks(hass: Hass, ids: string[]) {
  if (!hass.callWS) throw new Error('No connection to Home Assistant');
  const value = [...new Set(ids)].sort();
  await hass.callWS({ type: 'frontend/set_user_data', key: KEY, value });
  set(value);
}

/** For tests: forget what was read. */
export function resetPillPicks() { picks = undefined; reading = undefined; }

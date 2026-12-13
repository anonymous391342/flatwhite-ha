/**
 * TEMPORARY diagnostics: why does the dashboard sometimes reload when you come back to it?
 *
 * Each page load is a "session", kept in localStorage (the last 40). A session records how it
 * started (navigation type, whether Chrome had discarded it), the build it ran, when it was last
 * alive, when it was hidden or shown, Home Assistant's connection drops, and whether the page
 * unloaded itself (beforeunload / pagehide) or simply stopped (killed by the browser).
 *
 * On every load, one line about the session before it goes to Home Assistant's system log
 * (logger "flatwhite.reload_trace"), so it can be read without a browser console.
 * In a console: flatwhiteReloads() prints them all.
 *
 * Remove this file and its import in index.ts once the cause is known.
 */
const KEY = 'flatwhite-reload-trace';
const MAX = 40;
const HEARTBEAT_MS = 30_000;

interface Session {
  id: string;
  start: number;
  build: string;
  nav: string;
  discarded: boolean;
  lastSeen: number;
  /** Set while the page is hidden: when it went. */
  hiddenAt?: number;
  /** How the page ended, if it got to say so. Cleared again if the page comes back (bfcache, iOS). */
  unload?: string;
  unloadAt?: number;
  unloadVisible?: string;
  /** Home Assistant connection changes, newest last. */
  conn: string[];
}

function read(): Session[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function write(all: Session[]) {
  try { localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX))); } catch { /* storage full or blocked: nothing to do */ }
}

const time = (t?: number) => t ? new Date(t).toLocaleTimeString('en-GB', { hour12: false }) : '-';
const span = (ms: number) => ms < 90_000 ? `${Math.round(ms / 1000)} s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`;

function buildId() {
  try { return new URL(import.meta.url).searchParams.get('v') || 'unknown'; } catch { return 'unknown'; }
}

function navType() {
  try { return (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type || 'unknown'; } catch { return 'unknown'; }
}

/** A best guess at how the previous page ended, from what it managed to record. */
function verdict(prev: Session, now: number) {
  if (prev.unload) {
    const where = prev.unloadVisible === 'hidden' ? 'while hidden' : 'while on screen';
    return `unloaded itself ${where} (${prev.unload} at ${time(prev.unloadAt)}), new page ${span(now - (prev.unloadAt || now))} later`;
  }
  if (prev.hiddenAt) return `killed in the background without an unload event (hidden at ${time(prev.hiddenAt)}, last alive ${time(prev.lastSeen)}, hidden ${span(now - prev.hiddenAt)} before this load)`;
  return `stopped while on screen without an unload event (last alive ${time(prev.lastSeen)}): a crash, or the app was closed`;
}

function device() {
  const ua = navigator.userAgent;
  const app = /Home Assistant\//.test(ua) ? 'Companion app' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'browser';
  const os = /iPad|Macintosh.*Mobile|Macintosh/.test(ua) && navigator.maxTouchPoints > 1 ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'other';
  return `${os} ${app} ${screen.width}x${screen.height}`;
}

/** Writes one warning to Home Assistant's system log, once the frontend has a connection. */
function report(message: string) {
  const started = Date.now();
  const attempt = () => {
    const hass = (document.querySelector('home-assistant') as any)?.hass;
    if (hass?.connected && hass.callService) {
      Promise.resolve(hass.callService('system_log', 'write', { message, level: 'warning', logger: 'flatwhite.reload_trace' })).catch(() => {});
      return;
    }
    if (Date.now() - started < 120_000) setTimeout(attempt, 2000);
  };
  attempt();
}

let current: Session | undefined;
let lastConnAt = 0;
let shownAt = Date.now();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') shownAt = Date.now(); });

/* ---- In-page rebuilds: the home card tearing down and redrawing the whole page, which looks like a reload. ---- */

const lastParts = new WeakMap<object, Record<string, string>>();
let cardsBuilt = 0;
let forced = '';
let queued: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
const short = (s?: string) => s === undefined ? '(none)' : s.length > 80 ? `${s.slice(0, 77)}…` : s;

/** Call just before a rebuild that something asked for explicitly (setConfig, editor), so it is labelled. */
export function noteForcedBuild(why: string) { forced = why; }

/** Call when the home card is about to rebuild its page, with what its page depends on. */
export function noteBuild(owner: object, parts: Record<string, unknown>) {
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(parts)) {
    if (k === 'config' && v && typeof v === 'object') for (const [ck, cv] of Object.entries(v)) flat[`config.${ck}`] = JSON.stringify(cv) ?? '';
    else flat[k] = JSON.stringify(v) ?? '';
  }
  const prev = lastParts.get(owner);
  lastParts.set(owner, flat);
  const why = forced; forced = '';
  let reason: string;
  if (!prev) {
    cardsBuilt++;
    if (cardsBuilt === 1) return;
    reason = `Home Assistant created a new home card (#${cardsBuilt} in this page load)${why ? `, via ${why}` : ''}`;
  } else {
    const changed = [...new Set([...Object.keys(prev), ...Object.keys(flat)])].filter((k) => prev[k] !== flat[k]);
    // Tapping a room in the dock rebuilds by design.
    if (changed.length === 1 && changed[0] === 'room') return;
    reason = !changed.length
      ? `forced rebuild, nothing changed${why ? ` (${why})` : ''}`
      : `rebuild${why ? ` (${why})` : ''} because ${changed.slice(0, 5).map((k) => `${k}: ${short(prev[k])} → ${short(flat[k])}`).join('; ')}${changed.length > 5 ? ` (+${changed.length - 5} more)` : ''}`;
  }
  queue(reason, 'rebuild');
}

/** Call when a new home card carried on with the page of the one it replaced, so nothing was drawn again. */
export function noteAdopted() { queue('Home Assistant replaced the home card; the new one kept the old page (no redraw)', 'kept'); }

function queue(reason: string, tag: string) {
  const now = Date.now();
  const context = `${document.visibilityState}, ${document.visibilityState === 'visible' ? `${span(now - shownAt)} after the page was shown` : 'page hidden'}${lastConnAt && now - lastConnAt < 120_000 ? `, ${span(now - lastConnAt)} after a connection change` : ''}`;
  queued.push(`${time(now)} ${reason} [${context}]`);
  if (current) { current.conn.push(`${tag}@${time(now)}`); if (current.conn.length > 12) current.conn.splice(0, current.conn.length - 12); }
  // Several rebuilds in a burst go out as one log line.
  if (!flushTimer) flushTimer = setTimeout(() => {
    flushTimer = undefined;
    const lines = queued; queued = [];
    report(`Flatwhite home card on ${device()}: ${lines.join(' || ')}`);
  }, 5000);
}

export function startReloadTrace() {
  if ((window as any).__flatwhiteReloadTrace) return;
  (window as any).__flatwhiteReloadTrace = true;

  const now = Date.now();
  const all = read();
  const prev = all[all.length - 1];
  const me: Session = {
    id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    start: now,
    build: buildId(),
    nav: navType(),
    discarded: !!(document as any).wasDiscarded,
    lastSeen: now,
    hiddenAt: document.visibilityState === 'hidden' ? now : undefined,
    conn: [],
  };
  current = me;
  all.push(me);
  write(all);

  const save = () => {
    me.lastSeen = Date.now();
    const list = read();
    const i = list.findIndex((s) => s.id === me.id);
    if (i >= 0) list[i] = me; else list.push(me);
    write(list);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') me.hiddenAt = Date.now();
    else { me.hiddenAt = undefined; me.unload = undefined; me.unloadAt = undefined; }
    save();
  });
  window.addEventListener('pageshow', (e) => {
    // Back from the bfcache: the earlier pagehide wasn't the end after all.
    if (e.persisted) { me.unload = undefined; me.unloadAt = undefined; me.conn.push(`bfcache-restore@${time(Date.now())}`); save(); }
  });
  const ended = (kind: string) => () => {
    me.unload = kind; me.unloadAt = Date.now(); me.unloadVisible = document.visibilityState; save();
  };
  window.addEventListener('beforeunload', ended('beforeunload'));
  window.addEventListener('pagehide', (e) => ended(e.persisted ? 'pagehide-bfcache' : 'pagehide')());
  document.addEventListener('freeze', () => { me.conn.push(`frozen@${time(Date.now())}`); save(); });
  document.addEventListener('resume', () => { me.conn.push(`resumed@${time(Date.now())}`); save(); });
  // Home Assistant's frontend announces its websocket state on window.
  window.addEventListener('connection-status', (e: Event) => {
    lastConnAt = Date.now();
    me.conn.push(`${String((e as CustomEvent).detail)}@${time(Date.now())}`);
    if (me.conn.length > 12) me.conn.splice(0, me.conn.length - 12);
    save();
  });
  setInterval(() => { if (document.visibilityState === 'visible') save(); }, HEARTBEAT_MS);

  (window as any).flatwhiteReloads = () => console.table(read().map((s) => ({ ...s, start: new Date(s.start).toLocaleString(), lastSeen: time(s.lastSeen), hiddenAt: time(s.hiddenAt), unloadAt: time(s.unloadAt), conn: s.conn.join(' ') })));

  const parts = [
    `Flatwhite page load on ${device()}: nav=${me.nav}`,
    me.discarded ? 'browser had discarded the tab' : '',
    `build ${me.build}`,
  ];
  if (prev) {
    parts.push(`previous page (opened ${new Date(prev.start).toLocaleString('en-GB')}, ran ${span((prev.unloadAt || prev.lastSeen) - prev.start)}) ${verdict(prev, now)}`);
    if (prev.build !== me.build) parts.push(`build changed ${prev.build} → ${me.build}`);
    if (prev.conn.length) parts.push(`its events: ${prev.conn.join(', ')}`);
  } else parts.push('no earlier page recorded on this device');
  report(parts.filter(Boolean).join(' | '));
}

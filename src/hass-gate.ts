import type { Entity, Hass } from './types';

/**
 * Skips Home Assistant updates that change nothing the dashboard shows.
 *
 * Home Assistant hands every card a new `hass` whenever any entity in the house changes. In a home
 * with Bluetooth trackers, power meters and the like that is dozens of times a minute, and almost
 * none of those entities are on the dashboard (measured: 38 updates a minute, 4 of them relevant).
 *
 * The gate learns which entities the page uses by watching what it reads: the `hass` it hands out
 * has a `states` object that records each entity looked up through it. A new `hass` goes through
 * only when one of those entities changed, when an entity was added or removed, or when anything
 * besides `states` changed (registries, user, theme, connection, language).
 *
 * Reads always see the latest states, including those of updates that were skipped, so a tap
 * handler or a card's own timer never works from an old value.
 */
export class HassGate {
  private reads = new Set<string>();
  private latest?: Hass;
  private count = 0;

  /** The newest `hass`, unwrapped. For code whose reads should not count, such as discovery, which is cached on the registries. */
  get raw() { return this.latest; }

  /** Entities the page has read so far. */
  get watched(): ReadonlySet<string> { return this.reads; }

  /** Takes Home Assistant's new `hass`. Returns the `hass` to hand to the page, or undefined when nothing it reads changed. */
  offer(value: Hass): Hass | undefined {
    const prev = this.latest;
    const count = Object.keys(value.states).length;
    this.latest = value;
    const changed = !prev || this.changed(prev, value, count);
    this.count = count;
    return changed ? this.wrap(value) : undefined;
  }

  private changed(prev: Hass, next: Hass, count: number) {
    // Anything besides the states is compared by identity: Home Assistant keeps the same object when it did not change.
    const keys = Object.keys(next) as (keyof Hass)[];
    if (keys.length !== Object.keys(prev).length) return true;
    for (const key of keys) if (key !== 'states' && next[key] !== prev[key]) return true;
    if (next.states === prev.states) return false;
    // Added or removed entities: discovery and the cards that look entities up by name depend on the list.
    if (count !== this.count) return true;
    for (const id of this.reads) if (next.states[id] !== prev.states[id]) return true;
    return false;
  }

  private wrap(value: Hass): Hass {
    const current = () => this.latest!.states;
    const note = (key: string | symbol) => { if (typeof key === 'string') this.reads.add(key); };
    // An empty target: every key comes from the latest states, so reads never go stale.
    const states = new Proxy({} as Record<string, Entity>, {
      get: (_target, key) => { note(key); return (current() as any)[key]; },
      has: (_target, key) => { note(key); return key in current(); },
      ownKeys: () => Reflect.ownKeys(current()),
      getOwnPropertyDescriptor: (_target, key) => {
        const d = Reflect.getOwnPropertyDescriptor(current(), key);
        return d && { ...d, configurable: true };
      },
    });
    return { ...value, states };
  }
}

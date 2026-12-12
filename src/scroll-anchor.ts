/**
 * Scroll anchoring that only answers to real size changes. The home card turns the browser's own anchoring off
 * (`overflow-anchor: none`) and uses this instead: Safari anchors on a line of text, and when a card replaced
 * that text with the same text on an update, Safari moved the page by a line (about 33 px) with nothing having
 * changed size. Browsers without anchoring at all (older WebKit) get it too: a card further up that grows a
 * moment after loading no longer pushes what you are looking at down.
 *
 * The anchor is the card at the top of the screen (the topmost one still visible). When any watched
 * element changes size, the anchor's distance from the top of the screen is measured again and the
 * page is scrolled by the difference, before the browser paints, so nothing is seen to move.
 */

/** Right after a tap or key the change is the user's own (a card they opened); it is left alone this long. */
export const OWN_CHANGE_MS = 1000;

export interface Box { top: number; bottom: number }

/** The element to keep still: of those reaching below the top edge, the one starting highest. */
export function pickAnchor<T>(items: { item: T; box: Box }[], viewTop: number): T | undefined {
  let best: { item: T; box: Box } | undefined;
  for (const x of items) {
    if (x.box.bottom <= viewTop + 1 || x.box.bottom - x.box.top < 1) continue;
    if (!best || x.box.top < best.box.top) best = x;
  }
  return best?.item;
}

/** How far to scroll so the anchor is back where it was (0 when it hardly moved). */
export function correction(before: number, after: number): number {
  const d = after - before;
  return Math.abs(d) < 1 ? 0 : d;
}

/** Whether the browser anchors scrolling by itself (then this does nothing). */
export function nativeAnchoring(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto');
}

export class ScrollAnchor {
  private items: Element[] = [];
  private resize?: ResizeObserver;
  private anchor?: Element;
  private anchorTop = 0;
  private lastOwn = -Infinity;
  private on = false;
  /** The scroller whose own anchoring is switched off while this runs, and what it had before. */
  private offOn?: HTMLElement;
  private before = '';
  private readonly enabled: boolean;

  constructor(
    private scroller: () => Element,
    private busy: () => boolean = () => false,
    private now: () => number = () => performance.now(),
    /** Runs the correcting scroll, so other scroll watchers know it is Flatwhite's own. */
    private run: (scroll: () => void) => void = f => f(),
    enabled = !nativeAnchoring(),
  ) { this.enabled = enabled && typeof ResizeObserver !== 'undefined'; }

  start() {
    if (!this.enabled || this.on) return;
    this.on = true;
    document.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    for (const t of ['click', 'keydown', 'touchend', 'pointerup'] as const) document.addEventListener(t, this.onOwn, { capture: true, passive: true });
    // Off on the scroller itself: Safari ignored overflow-anchor: none on the cards and kept anchoring on their text.
    const sc = this.scroller() as HTMLElement;
    this.offOn = sc;
    this.before = sc.style.getPropertyValue('overflow-anchor');
    sc.style.setProperty('overflow-anchor', 'none');
    this.resize = new ResizeObserver(() => this.adjust());
    for (const e of this.items) this.resize.observe(e);
    this.measure();
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    document.removeEventListener('scroll', this.onScroll, { capture: true });
    for (const t of ['click', 'keydown', 'touchend', 'pointerup'] as const) document.removeEventListener(t, this.onOwn, { capture: true });
    this.resize?.disconnect();
    this.resize = undefined;
    if (this.offOn) {
      if (this.before) this.offOn.style.setProperty('overflow-anchor', this.before);
      else this.offOn.style.removeProperty('overflow-anchor');
      this.offOn = undefined;
    }
  }

  /** The elements that can move the page: the cards and what sits above them. */
  watch(items: Element[]) {
    if (items.length === this.items.length && items.every((e, i) => e === this.items[i])) return;
    this.items = items;
    if (!this.on || !this.resize) return;
    this.resize.disconnect();
    for (const e of items) this.resize.observe(e);
    this.measure();
  }

  private viewTop() {
    const s = this.scroller();
    return s === document.scrollingElement || s === document.documentElement ? 0 : s.getBoundingClientRect().top;
  }

  /** Picks the anchor and remembers where it is now. */
  private measure() {
    const viewTop = this.viewTop();
    this.anchor = pickAnchor(this.items.filter(e => e.isConnected).map(item => ({ item, box: item.getBoundingClientRect() })), viewTop);
    this.anchorTop = this.anchor ? this.anchor.getBoundingClientRect().top : 0;
  }

  private adjust() {
    const a = this.anchor;
    if (!a?.isConnected || this.busy() || this.now() - this.lastOwn < OWN_CHANGE_MS) { this.measure(); return; }
    const d = correction(this.anchorTop, a.getBoundingClientRect().top);
    if (d) {
      const s = this.scroller();
      this.run(() => s.scrollBy({ top: d, behavior: 'instant' as ScrollBehavior }));
    }
    this.measure();
  }

  private onScroll = () => this.measure();
  private onOwn = () => { this.lastOwn = this.now(); };
}

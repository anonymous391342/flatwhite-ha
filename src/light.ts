/**
 * One light for the whole dashboard.
 *
 * The glass reads, as inherited CSS custom properties:
 *   --px / --py   where the light falls on a panel (specular highlight)
 *   --ang         the direction of the light, for the brightest part of the rim
 *   --sx / --sy   unit vector pointing away from the light (which way the shadow falls)
 *
 * Only the light moves; panels and photos stay put (moving content is tiring to look at).
 *
 * The sun: at rest the light is the sun for the time of day, low on the left in the morning,
 * overhead at noon, right in the evening. The sun is so far away that its rays are parallel, so
 * every panel gets the same direction wherever it sits and however far the page is scrolled. Those
 * values are written once, on the page, and inherited: a scroll costs the light nothing, and the
 * shadows never shift when it stops.
 *
 * The lamp: a point light that fades in over the sun, at a fingertip for a moment after a tap,
 * or under the cursor on a Mac when following is turned on (off by default, see `follow`). While
 * it is lit each panel gets its own values, from its own position.
 *
 * Every frame the lamp moves restyles and repaints every panel, which a phone can't afford while
 * it is also scrolling (issue #10: ~15 fps in the Android app). So on touch screens a scroll never
 * moves the lamp, a scroll stops any drift in progress, and the panels are re-measured once the
 * scroll settles. Values are written only when they change, and at most about 25 times a second
 * while the lamp moves, because each write repaints every glass panel (expensive in Safari).
 * Nothing animates while nothing changes, so an always-on iPad stays idle.
 *
 * Shadows stay behind the cards. A card's shadow is painted with the card, over anything painted
 * before it. So each grid's cards are stacked by where they sit along the way the shadows fall:
 * whatever a shadow falls onto is stacked above the card casting it (`order`). The sun gives every card the same
 * shadow direction, the lamp gives each its own, pointing away from the lamp; either way a card is stacked above
 * the ones whose shadows can reach it, so a shadow always falls behind its neighbours and never onto their faces.
 */
/** The highest stacking level given to a card: below the room dock and the Customise layers (home.css). */
export const MAX_STACK = 30;
/** On touch screens, the panels are re-measured this long after the last scroll event. */
export const SETTLE_MS = 150;
/** How far toward the sun the highlight sits from a panel's centre, as a share of the panel's size. */
const SPOT = 0.85;

export class Lighting {
  private panels: HTMLElement[] = [];
  private rects = new Map<HTMLElement, DOMRect>();
  /** Where the lamp is, and where it is heading, in viewport pixels. */
  private light = { x: 0, y: 0 };
  private target = { x: 0, y: 0 };
  /** How much the lamp lights the panels, 0 (only the sun) to 1, and where that is heading. */
  private lamp = 0;
  private lampTarget = 0;
  /** Panels given a stacking level by `order`, and the way the shadows fell then (in steps of 10°). */
  private stacked: HTMLElement[] = [];
  private stackedFor = '';
  private stackDirty = true;
  private sizes?: ResizeObserver;
  /** Whether the panels carry their own values (written while the lamp is lit), which hide the page's. */
  private panelsLit = false;
  private raf = 0;
  private dirty = true;
  private pointerInside = false;
  private release?: ReturnType<typeof setTimeout>;
  private settle?: ReturnType<typeof setTimeout>;
  private scrolling = false;
  private readonly canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Follow the mouse. Off, the sun lights the page alone: following repaints every glass panel
   * up to 25 times a second just from moving the mouse around. */
  private follow = false;

  constructor(private host: HTMLElement, follow = false) {
    this.follow = follow;
    host.addEventListener('pointermove', this.onMove, { passive: true });
    host.addEventListener('pointerleave', this.onLeave, { passive: true });
    host.addEventListener('click', this.onTap, { passive: true });
    document.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
    document.addEventListener('scrollend', this.onScrollEnd, { passive: true, capture: true });
    window.addEventListener('resize', this.invalidate, { passive: true });
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    for (const p of this.stacked) p.style.removeProperty('z-index');
    this.stacked = [];
    this.sizes?.disconnect();
    if (this.release) clearTimeout(this.release);
    if (this.settle) clearTimeout(this.settle);
    this.host.removeEventListener('pointermove', this.onMove);
    this.host.removeEventListener('pointerleave', this.onLeave);
    this.host.removeEventListener('click', this.onTap);
    document.removeEventListener('scroll', this.onScroll, { capture: true });
    document.removeEventListener('scrollend', this.onScrollEnd, { capture: true });
    window.removeEventListener('resize', this.invalidate);
  }

  /** Turn following the mouse on or off. Turned off, the lamp fades and the sun is left. */
  setFollow(on: boolean) {
    if (this.follow === on) return;
    this.follow = on;
    if (!on && this.pointerInside) {
      this.pointerInside = false;
      this.lampTarget = 0;
      this.kick();
    }
  }

  /** Replace the set of lit panels (after each rebuild). */
  setPanels(panels: HTMLElement[]) {
    for (const p of this.stacked) p.style.removeProperty('z-index');
    this.stacked = [];
    this.stackedFor = '';
    this.stackDirty = true;
    this.panels = panels;
    this.panelsLit = false;
    this.dirty = true;
    // Cards reach their size as their content loads, after this: re-rank whenever one of them, or the grid they
    // sit in, changes size. Nothing happens while nothing changes.
    this.sizes?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.sizes = new ResizeObserver(() => { this.dirty = true; this.stackDirty = true; this.kick(true); });
      for (const p of panels) { this.sizes.observe(p); if (p.parentElement) this.sizes.observe(p.parentElement); }
    }
    this.paintNow();
  }

  /** With only the sun lighting the page, paint at once rather than on the next frame, so a rebuilt page or a
   * new sun never shows a frame of the old light; with the lamp lit, on the next frame as usual. */
  private paintNow() {
    if (this.lit() || this.scrolling) { this.kick(true); return; }
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    // Measuring here also means a page still being built gets its styles worked out before its theme and backdrop
    // arrive, so those then ease in: the dashboard's gentle fade-in on load. Stacking is checked again next frame.
    this.frame(true);
    if (this.stackDirty) this.kick(true);
  }

  /** Light the page from this direction (a unit vector toward the sun), e.g. the real sun from
   * Home Assistant; undefined goes back to the sun for the clock. */
  setSun(dir: { x: number; y: number } | undefined) {
    this.sunDir = dir;
    this.paintNow();
  }
  private sunDir?: { x: number; y: number };

  /** Move the sun on (called every 15 seconds; a write happens only when a value changes). */
  rest() {
    this.kick(true);
  }

  /** Sun position: low on the left in the morning, overhead at noon, right in the evening. */
  private restPoint() {
    const now = new Date();
    const t = Math.max(0, Math.min(1, (now.getHours() + now.getMinutes() / 60 - 7) / 13));
    return { x: innerWidth * (0.08 + 0.84 * t), y: -innerHeight * (0.12 + 0.3 * Math.sin(Math.PI * t)) };
  }

  /** Unit vector toward the sun: the way to the sun's position from the middle of the screen. */
  private sun() {
    if (this.sunDir) return this.sunDir;
    const p = this.restPoint();
    const dx = p.x - innerWidth / 2, dy = p.y - innerHeight / 2;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  private lit() { return this.lamp > 0 || this.lampTarget > 0; }

  private invalidate = () => { this.dirty = true; this.stackDirty = true; this.kick(true); };

  /** Stacks `list` (siblings) so that whatever a shadow can fall onto lies above the card casting it: the card next
   * to it on the shadow side, the one below it, and the one diagonally below on the shadow side. Where nothing
   * decides, the one further along the way the shadows fall goes higher. Positions on screen, not page order. */
  private rankAlongShadows(list: HTMLElement[], sx: number, sy: number, w = 0) {
    const rects = list.map((p) => this.rect(p));
    const n = list.length, slack = 4;
    // Which way each card's shadow falls, and how far along it the card sits. The sun is the same for every card;
    // the lamp, blended over it exactly as the panels are lit, points each card's shadow away from the lamp.
    const centres = rects.map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
    const dirs = centres.map((c) => {
      if (w <= 0) return { x: sx, y: sy };
      const ax = c.x - this.light.x, ay = c.y - this.light.y;
      const away = Math.hypot(ax, ay) || 1;
      const x = sx * (1 - w) + (ax / away) * w, y = sy * (1 - w) + (ay / away) * w;
      const len = Math.hypot(x, y) || 1;
      return { x: x / len, y: y / len };
    });
    const above: number[][] = list.map(() => []); // above[i]: the ones that must be stacked over i
    const below = new Array(n).fill(0);           // how many must be stacked under each
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const a = rects[i], b = rects[j];
      const sideBySide = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0;
      const stacked = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0;
      const d = dirs[i]; // the way i's own shadow falls: what it can reach is stacked above it
      const onShadowSide = d.x < -0.05 ? b.right <= a.left + slack : d.x > 0.05 ? b.left >= a.right - slack : false;
      const underneath = d.y > 0.05 && b.top >= a.bottom - slack;
      if ((sideBySide && onShadowSide) || (stacked && underneath) || (underneath && onShadowSide)) { above[i].push(j); below[j]++; }
    }
    // Further along the way the shadows fall: along the sun, and away from the lamp where it is lit.
    const along = centres.map((c) => (w <= 0 ? c.x * sx + c.y * sy
      : (c.x * sx + c.y * sy) * (1 - w) + Math.hypot(c.x - this.light.x, c.y - this.light.y) * w));
    const done = new Array(n).fill(false);
    for (let level = 1; level <= n; level++) {
      // The lowest-ranked of those with nothing left that must go under them (any, should a cycle remain).
      let pick = -1;
      for (let i = 0; i < n; i++) if (!done[i] && below[i] === 0 && (pick < 0 || along[i] < along[pick])) pick = i;
      if (pick < 0) for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || along[i] < along[pick])) pick = i;
      done[pick] = true;
      for (const j of above[pick]) below[j]--;
      list[pick].style.zIndex = String(Math.min(MAX_STACK, level));
      this.stacked.push(list[pick]);
    }
  }

  /** Stack the cards so their shadows stay behind their neighbours (see the top of this file): within each grid,
   * the further along the way the shadows fall a card sits, the higher it is stacked. Where cards sit on screen,
   * not their order in the page, which a saved order and the grid filling gaps can make differ. Redone when the
   * shadows turn by about 10° or the layout changes; scrolling moves every card alike, so it never changes. */
  private order(sun: { x: number; y: number }, w = 0) {
    const sx = -sun.x, sy = -sun.y; // the way shadows fall
    const bearing = Math.round((Math.atan2(sy, sx) * 180) / Math.PI / 10);
    // With the lamp lit the order follows the lamp, so it is redone as it moves, but only once it has moved far
    // enough to put cards in another order (a cell about half a card wide), not on every frame it is written.
    const key = w > 0.02
      ? `l${bearing},${Math.round(w * 4)},${Math.round(this.light.x / 48)},${Math.round(this.light.y / 48)}`
      : `s${bearing}`;
    if (key === this.stackedFor && !this.stackDirty) return;
    // Not laid out yet (the card not on the page): leave it for a later frame.
    if (!this.host.isConnected) return;
    this.stackDirty = false;
    this.stackedFor = key;
    this.dirty = true; // measure everything afresh: positions cached before a scroll would not compare
    for (const p of this.stacked) p.style.removeProperty('z-index');
    this.stacked = [];
    // Siblings stack against each other, so each grid is ranked on its own.
    const groups = new Map<Node, HTMLElement[]>();
    for (const p of this.panels) {
      if (!p.isConnected || !p.parentNode || p.matches('.rail,.dock')) continue;
      const list = groups.get(p.parentNode) ?? [];
      list.push(p);
      groups.set(p.parentNode, list);
    }
    // Outer grids first, so a section's own glass can be ranked with the grid around it (below).
    const depth = (n: Node) => { let d = 0; for (let e: Node | null = n; e; e = e.parentNode) d++; return d; };
    const handled = new Set<Node>();
    for (const [parent, panels] of [...groups].sort((a, b) => depth(a[0]) - depth(b[0]))) {
      if (handled.has(parent)) continue;
      // Everything in the grid is ranked, not only the glass, or a section holding glass of its own (the light tiles,
      // the glances) would stay under every ranked card and their shadows. Such a section is not given a level
      // itself: its glass is ranked with the grid around it. A level on the section would make it a layer of its
      // own, and Safari applies the saturation of glass inside such a layer only some frames after showing it.
      const list: HTMLElement[] = [];
      for (const e of [...(parent as ParentNode).children]) {
        if (!(e instanceof HTMLElement) || e.matches('.rail,.dock')) continue;
        if (panels.includes(e)) { list.push(e); continue; }
        const inner = this.panels.filter((p) => p !== e && p.isConnected && e.contains(p));
        if (inner.length) { list.push(...inner); for (const p of inner) if (p.parentNode) handled.add(p.parentNode); }
        else if (this.rect(e).width > 0) list.push(e);
      }
      if (list.length < 2) continue;
      this.rankAlongShadows(list, sx, sy, w);
    }
  }


  /** The sun doesn't care about scrolling. A lamp following the mouse keeps up with the page; on touch it waits until the scroll settles. */
  private onScroll = () => {
    if (!this.lit()) return;
    if (this.canHover) { this.invalidate(); return; }
    if (!this.scrolling) {
      this.scrolling = true;
      // Finish any drift now rather than restyling every panel on every frame of the scroll.
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.light = { ...this.target };
      this.lamp = this.lampTarget;
    }
    if (this.settle) clearTimeout(this.settle);
    this.settle = setTimeout(this.onScrollEnd, SETTLE_MS);
  };

  private onScrollEnd = () => {
    if (!this.scrolling) return;
    this.scrolling = false;
    if (this.settle) clearTimeout(this.settle);
    this.settle = undefined;
    this.dirty = true;
    this.kick();
  };

  /** Light the lamp at a point; it starts there rather than flying in from wherever it last was. */
  private aim(x: number, y: number) {
    this.target = { x, y };
    if (!this.lamp) this.light = { x, y };
    this.lampTarget = 1;
    this.kick();
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && this.canHover && this.follow) {
      this.pointerInside = true;
      this.aim(e.clientX, e.clientY - 120);
    }
  };

  private onLeave = () => {
    if (!this.pointerInside) return;
    this.pointerInside = false;
    this.lampTarget = 0;
    this.kick();
  };

  private onTap = (e: MouseEvent) => {
    // A click from a mouse (or from the keyboard, at 0,0) isn't a fingertip. Older Safari sends a
    // plain MouseEvent without pointerType; on a device that can't hover that is a tap.
    const type = (e as PointerEvent).pointerType;
    if (type ? type === 'mouse' : this.canHover) return;
    if (!e.clientX && !e.clientY) return;
    // A tap is a little lamp: the glass lights up where the finger lands, then fades back to the sun.
    // It listens for the tap (click), not the touch, so the touch that starts a scroll doesn't light it.
    this.aim(e.clientX, e.clientY - 60);
    if (this.release) clearTimeout(this.release);
    this.release = setTimeout(() => { this.release = undefined; this.lampTarget = 0; this.kick(); }, 1400);
  };

  private rect(panel: HTMLElement) {
    let r = this.rects.get(panel);
    if (!r || this.dirty) {
      if (this.dirty) { this.rects.clear(); this.dirty = false; }
      r = panel.getBoundingClientRect();
      this.rects.set(panel, r);
    }
    return r;
  }

  /** When the light last wrote to the panels; moving writes are capped at about 25 per second. */
  private last = 0;
  private kick(once = false) {
    if (this.raf || this.scrolling) return;
    this.raf = requestAnimationFrame(() => this.frame(once));
  }

  /** Set a custom property only when its value has changed since the last write. */
  private write(el: HTMLElement, index: number, value: string) {
    // Compared with the element's own inline style (cheap, no layout), so a value changed elsewhere is never skipped.
    if (el.style.getPropertyValue(VARS[index]) === value) return;
    el.style.setProperty(VARS[index], value);
  }

  /** Light along `v` (a unit vector toward the light), with the highlight at (px, py). */
  private apply(el: HTMLElement, v: { x: number; y: number }, px: string, py: string) {
    const angle = Math.atan2(v.y, v.x);
    this.write(el, 0, px);
    this.write(el, 1, py);
    this.write(el, 2, `${((angle * 180) / Math.PI + 90).toFixed(0)}deg`);
    this.write(el, 3, (-v.x).toFixed(2));
    this.write(el, 4, (-v.y).toFixed(2));
  }

  private frame(once: boolean) {
    this.raf = 0;
    const ease = this.still ? 1 : 0.16;
    this.light.x += (this.target.x - this.light.x) * ease;
    this.light.y += (this.target.y - this.light.y) * ease;
    this.lamp += (this.lampTarget - this.lamp) * ease;
    if (Math.abs(this.lampTarget - this.lamp) < 0.01) this.lamp = this.lampTarget;
    const moving = this.lamp !== this.lampTarget
      || (this.lamp > 0 && Math.abs(this.target.x - this.light.x) + Math.abs(this.target.y - this.light.y) > 0.6);
    // Each write repaints every glass panel (shadow, highlight, backdrop blur), so while the lamp is
    // moving write at most about 25 times a second. The final position is always written.
    const now = performance.now();
    if (!once && moving && now - this.last < 40) { this.kick(); return; }
    this.last = now;

    // The sun, once, on the page: every panel inherits it.
    const sun = this.sun();
    this.apply(this.host, sun, `${(50 + sun.x * SPOT * 100).toFixed(0)}%`, `${(50 + sun.y * SPOT * 100).toFixed(0)}%`);

    if (this.lamp === 0) {
      this.order(sun);
      // Lamp out: hand the panels back to the page's sun.
      if (this.panelsLit) {
        for (const panel of this.panels) for (const name of VARS) panel.style.removeProperty(name);
        this.panelsLit = false;
      }
      return;
    }

    // Lamp lit: each panel is lit from its own position, the lamp blended over the sun.
    const w = this.lamp;
    // Each card's shadow now points away from the lamp rather than along the sun, so the cards are stacked for the
    // lamp too: without this they keep the sun's order and a card's shadow falls on the neighbour beside it.
    this.order(sun, w);
    for (const panel of this.panels) {
      if (!panel.isConnected) continue;
      const r = this.rect(panel);
      if (r.bottom < -200 || r.top > innerHeight + 200) continue;
      const dx = this.light.x - (r.left + r.width / 2);
      const dy = this.light.y - (r.top + r.height / 2);
      const len = Math.hypot(dx, dy) || 1;
      const vx = sun.x * (1 - w) + (dx / len) * w, vy = sun.y * (1 - w) + (dy / len) * w;
      const vlen = Math.hypot(vx, vy) || 1;
      const px = r.width * (0.5 + sun.x * SPOT) * (1 - w) + (this.light.x - r.left) * w;
      const py = r.height * (0.5 + sun.y * SPOT) * (1 - w) + (this.light.y - r.top) * w;
      this.apply(panel, { x: vx / vlen, y: vy / vlen }, `${px.toFixed(0)}px`, `${py.toFixed(0)}px`);
    }
    this.panelsLit = true;
    if (moving && !once) this.kick();
  }
}

const VARS = ['--px', '--py', '--ang', '--sx', '--sy'] as const;

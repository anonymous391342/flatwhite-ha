/**
 * One light source for the whole dashboard.
 *
 * Every registered glass panel gets, as inherited CSS custom properties:
 *   --px / --py   where the light falls on the panel, in panel pixels (specular highlight)
 *   --ang         the angle from the panel's centre to the light (brightest part of the rim)
 *   --sx / --sy   unit vector pointing away from the light (which way the shadow falls)
 *
 * Only the light moves; panels and photos stay put (moving content is tiring to look at).
 * The light rests where the sun would be for the time of day, follows the
 * cursor on a Mac, and jumps to a fingertip on a tap before drifting home.
 * Nothing animates while nothing changes, so an always-on iPad stays idle.
 *
 * Every frame the light moves restyles and repaints every panel, which a phone can't afford while
 * it is also scrolling (issue #10: ~15 fps in the Android app). So on touch screens a scroll never
 * moves the light: the lamp answers taps, not the touch that starts a scroll; a scroll stops any
 * drift in progress; and the panels are re-measured once the scroll settles, not on every frame.
 *
 * Light values are also written only when they change, and at most about 25 times a second while
 * the light moves, because each write repaints every glass panel (expensive in Safari).
 */
/** On touch screens, the panels are re-measured this long after the last scroll event. */
export const SETTLE_MS = 150;

export class Lighting {
  private panels: HTMLElement[] = [];
  private rects = new Map<HTMLElement, DOMRect>();
  private light = { x: 0, y: 0 };
  private target = { x: 0, y: 0 };
  private raf = 0;
  private dirty = true;
  private pointerInside = false;
  private release?: ReturnType<typeof setTimeout>;
  private settle?: ReturnType<typeof setTimeout>;
  private scrolling = false;
  private readonly canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private host: HTMLElement) {
    const rest = this.restPoint();
    this.light = { ...rest };
    this.target = { ...rest };
    host.addEventListener('pointermove', this.onMove, { passive: true });
    host.addEventListener('pointerleave', this.onLeave, { passive: true });
    host.addEventListener('click', this.onTap, { passive: true });
    document.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
    document.addEventListener('scrollend', this.onScrollEnd, { passive: true, capture: true });
    window.addEventListener('resize', this.invalidate, { passive: true });
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    if (this.release) clearTimeout(this.release);
    if (this.settle) clearTimeout(this.settle);
    this.host.removeEventListener('pointermove', this.onMove);
    this.host.removeEventListener('pointerleave', this.onLeave);
    this.host.removeEventListener('click', this.onTap);
    document.removeEventListener('scroll', this.onScroll, { capture: true });
    document.removeEventListener('scrollend', this.onScrollEnd, { capture: true });
    window.removeEventListener('resize', this.invalidate);
  }

  /** Replace the set of lit panels (after each rebuild). */
  setPanels(panels: HTMLElement[]) {
    this.panels = panels;
    this.invalidate();
  }

  /** Re-aim the resting light (called once a minute as the "sun" moves). */
  rest() {
    if (this.release) return;
    if (this.canHover && this.pointerInside) return;
    const next = this.restPoint();
    // Ignore sub-pixel drift: a minute's change of the sun is not worth a repaint.
    if (Math.abs(next.x - this.target.x) < 3 && Math.abs(next.y - this.target.y) < 3) return;
    this.target = next;
    this.kick();
  }

  /** Sun position: low on the left in the morning, overhead at noon, right in the evening. */
  private restPoint() {
    const now = new Date();
    const t = Math.max(0, Math.min(1, (now.getHours() + now.getMinutes() / 60 - 7) / 13));
    return { x: innerWidth * (0.08 + 0.84 * t), y: -innerHeight * (0.12 + 0.3 * Math.sin(Math.PI * t)) };
  }

  private invalidate = () => { this.dirty = true; this.kick(true); };

  /** With a mouse the light keeps up with the page; on touch it waits until the scroll settles. */
  private onScroll = () => {
    if (this.canHover) { this.invalidate(); return; }
    if (!this.scrolling) {
      this.scrolling = true;
      // Finish any drift now rather than restyling every panel on every frame of the scroll.
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.light = { ...this.target };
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

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && this.canHover) {
      this.pointerInside = true;
      this.target = { x: e.clientX, y: e.clientY - 120 };
      this.kick();
    }
  };

  private onLeave = () => {
    this.pointerInside = false;
    this.target = this.restPoint();
    this.kick();
  };

  private onTap = (e: MouseEvent) => {
    // A click from a mouse (or from the keyboard, at 0,0) isn't a fingertip. Older Safari sends a
    // plain MouseEvent without pointerType; on a device that can't hover that is a tap.
    const type = (e as PointerEvent).pointerType;
    if (type ? type === 'mouse' : this.canHover) return;
    if (!e.clientX && !e.clientY) return;
    // A tap is a little lamp: the glass lights up where the finger lands, then the sun returns.
    // It listens for the tap (click), not the touch, so the touch that starts a scroll doesn't light it.
    this.target = { x: e.clientX, y: e.clientY - 60 };
    if (this.release) clearTimeout(this.release);
    this.release = setTimeout(() => { this.release = undefined; this.target = this.restPoint(); this.kick(); }, 1400);
    this.kick();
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
  private write(panel: HTMLElement, index: number, value: string) {
    // Compared with the panel's own inline style (cheap, no layout), so a value changed elsewhere is never skipped.
    if (panel.style.getPropertyValue(VARS[index]) === value) return;
    panel.style.setProperty(VARS[index], value);
  }

  private frame(once: boolean) {
    this.raf = 0;
    const ease = this.still ? 1 : 0.16;
    this.light.x += (this.target.x - this.light.x) * ease;
    this.light.y += (this.target.y - this.light.y) * ease;
    const moving = Math.abs(this.target.x - this.light.x) + Math.abs(this.target.y - this.light.y) > 0.6;
    // Each write repaints every glass panel (shadow, highlight, backdrop blur), so while the light is
    // moving write at most about 25 times a second. The final position is always written.
    const now = performance.now();
    if (!once && moving && now - this.last < 40) { this.kick(); return; }
    this.last = now;
    for (const panel of this.panels) {
      if (!panel.isConnected) continue;
      const r = this.rect(panel);
      if (r.bottom < -200 || r.top > innerHeight + 200) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = cx - this.light.x;
      const dy = cy - this.light.y;
      const len = Math.hypot(dx, dy) || 1;
      this.write(panel, 0, `${(this.light.x - r.left).toFixed(0)}px`);
      this.write(panel, 1, `${(this.light.y - r.top).toFixed(0)}px`);
      this.write(panel, 2, `${((Math.atan2(-dy, -dx) * 180) / Math.PI + 90).toFixed(0)}deg`);
      this.write(panel, 3, (dx / len).toFixed(2));
      this.write(panel, 4, (dy / len).toFixed(2));
    }
    if (moving && !once) this.kick();
  }
}

const VARS = ['--px', '--py', '--ang', '--sx', '--sy'] as const;

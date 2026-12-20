/**
 * Pointer gesture recogniser: a pure state machine fed with pointer samples
 * (timestamps injected), so it can be unit-tested with synthetic streams.
 *
 * One finger: press → tap | long press | drag. Two fingers: pinch (scale + centre pan).
 * After a pinch, the remaining finger does nothing until all fingers lift, so a
 * pinch never ends in an accidental orbit.
 */

export interface PointerSample {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** Milliseconds. */
  readonly t: number;
}

export type GestureEvent =
  | { readonly type: 'press'; readonly x: number; readonly y: number }
  | { readonly type: 'tap'; readonly x: number; readonly y: number }
  | { readonly type: 'doubletap'; readonly x: number; readonly y: number }
  | { readonly type: 'longpress'; readonly x: number; readonly y: number }
  | { readonly type: 'dragstart'; readonly x: number; readonly y: number }
  | { readonly type: 'drag'; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number }
  | { readonly type: 'dragend'; readonly vx: number; readonly vy: number }
  | { readonly type: 'pinchstart'; readonly x: number; readonly y: number }
  | { readonly type: 'pinch'; readonly scale: number; readonly dx: number; readonly dy: number }
  | { readonly type: 'pinchend' }
  | { readonly type: 'release' };

export interface GestureOptions {
  readonly tapMaxMs: number;
  readonly slopPx: number;
  readonly doubleTapMs: number;
  readonly doubleTapSlopPx: number;
  /** A still press this long becomes a long press (the caller's timer asks). */
  readonly longPressMs: number;
  /** Only movement within this window counts toward release velocity. */
  readonly velocityWindowMs: number;
}

export const DEFAULT_GESTURES: GestureOptions = {
  tapMaxMs: 300,
  slopPx: 10,
  doubleTapMs: 320,
  doubleTapSlopPx: 36,
  longPressMs: 500,
  velocityWindowMs: 64,
};

type Mode = 'idle' | 'pending' | 'drag' | 'pinch' | 'locked';

export class GestureRecognizer {
  private readonly pointers = new Map<number, PointerSample>();
  private mode: Mode = 'idle';
  private start: PointerSample | null = null;
  private history: PointerSample[] = [];
  private lastTap: { x: number; y: number; t: number } | null = null;
  private pinchDistance = 0;
  private pinchCenter = { x: 0, y: 0 };

  constructor(private readonly options: GestureOptions = DEFAULT_GESTURES) {}

  get active(): boolean {
    return this.mode !== 'idle';
  }

  down(s: PointerSample): GestureEvent[] {
    this.pointers.set(s.id, s);
    if (this.pointers.size === 1) {
      this.mode = 'pending';
      this.start = s;
      this.history = [s];
      return [{ type: 'press', x: s.x, y: s.y }];
    }
    if (this.pointers.size === 2) {
      const out: GestureEvent[] = [];
      if (this.mode === 'drag') out.push({ type: 'dragend', vx: 0, vy: 0 });
      this.mode = 'pinch';
      const [p, q] = [...this.pointers.values()] as [PointerSample, PointerSample];
      this.pinchDistance = Math.max(1, Math.hypot(p.x - q.x, p.y - q.y));
      this.pinchCenter = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      out.push({ type: 'pinchstart', x: this.pinchCenter.x, y: this.pinchCenter.y });
      return out;
    }
    return [];
  }

  move(s: PointerSample): GestureEvent[] {
    const previous = this.pointers.get(s.id);
    if (!previous) return [];
    this.pointers.set(s.id, s);

    if (this.mode === 'pending' && this.start) {
      if (Math.hypot(s.x - this.start.x, s.y - this.start.y) <= this.options.slopPx) return [];
      this.mode = 'drag';
      this.history.push(s);
      return [
        { type: 'dragstart', x: this.start.x, y: this.start.y },
        { type: 'drag', x: s.x, y: s.y, dx: s.x - this.start.x, dy: s.y - this.start.y },
      ];
    }
    if (this.mode === 'drag') {
      this.history.push(s);
      if (this.history.length > 12) this.history.shift();
      return [{ type: 'drag', x: s.x, y: s.y, dx: s.x - previous.x, dy: s.y - previous.y }];
    }
    if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const [p, q] = [...this.pointers.values()] as [PointerSample, PointerSample];
      const distance = Math.max(1, Math.hypot(p.x - q.x, p.y - q.y));
      const center = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const event: GestureEvent = {
        type: 'pinch',
        scale: distance / this.pinchDistance,
        dx: center.x - this.pinchCenter.x,
        dy: center.y - this.pinchCenter.y,
      };
      this.pinchDistance = distance;
      this.pinchCenter = center;
      return [event];
    }
    return [];
  }

  /**
   * Called by a timer `longPressMs` after a press. Fires only if the finger is still
   * down, alone and unmoved; the gesture then ends as neither tap nor drag.
   */
  longPress(now: number): GestureEvent[] {
    if (this.mode !== 'pending' || !this.start || this.pointers.size !== 1) return [];
    if (now - this.start.t < this.options.longPressMs - 1) return [];
    this.mode = 'locked';
    this.lastTap = null;
    return [{ type: 'longpress', x: this.start.x, y: this.start.y }];
  }

  up(s: PointerSample): GestureEvent[] {
    if (!this.pointers.has(s.id)) return [];
    this.pointers.delete(s.id);
    const out: GestureEvent[] = [];

    if (this.mode === 'pending' && this.start && s.t - this.start.t <= this.options.tapMaxMs) {
      out.push({ type: 'tap', x: this.start.x, y: this.start.y });
      const last = this.lastTap;
      if (
        last &&
        s.t - last.t <= this.options.doubleTapMs &&
        Math.hypot(this.start.x - last.x, this.start.y - last.y) <= this.options.doubleTapSlopPx
      ) {
        out.push({ type: 'doubletap', x: this.start.x, y: this.start.y });
        this.lastTap = null;
      } else {
        this.lastTap = { x: this.start.x, y: this.start.y, t: s.t };
      }
    } else if (this.mode === 'drag') {
      this.history.push(s);
      out.push({ type: 'dragend', ...this.releaseVelocity(s.t) });
    } else if (this.mode === 'pinch' && this.pointers.size < 2) {
      out.push({ type: 'pinchend' });
      this.mode = 'locked';
    }

    if (this.pointers.size === 0) {
      this.mode = 'idle';
      this.start = null;
      out.push({ type: 'release' });
    } else if (this.mode === 'pending' || this.mode === 'drag') {
      this.mode = 'locked';
    }
    return out;
  }

  cancel(s: PointerSample): GestureEvent[] {
    if (!this.pointers.has(s.id)) return [];
    this.pointers.delete(s.id);
    const out: GestureEvent[] = [];
    if (this.mode === 'drag') out.push({ type: 'dragend', vx: 0, vy: 0 });
    if (this.mode === 'pinch') out.push({ type: 'pinchend' });
    this.mode = this.pointers.size === 0 ? 'idle' : 'locked';
    if (this.pointers.size === 0) out.push({ type: 'release' });
    return out;
  }

  /** Pixels per second over the recent window; zero if the finger paused before lifting. */
  private releaseVelocity(now: number): { vx: number; vy: number } {
    const recent = this.history.filter((h) => now - h.t <= this.options.velocityWindowMs);
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (!first || !last || last.t - first.t < 8) return { vx: 0, vy: 0 };
    const dt = (last.t - first.t) / 1000;
    return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
  }
}

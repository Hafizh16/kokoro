/**
 * Adaptive quality skeleton (DESIGN §6.4). An exponential moving average of frame
 * time steps the device-pixel-ratio down when frames are slow for a while and back
 * up when they have been fast for longer, so it never flaps. Shadow and MSAA tiers
 * hang off the same signal in M4.
 */

export type QualityTier = 'high' | 'medium' | 'low';

const STEPS: readonly { dpr: number; tier: QualityTier }[] = [
  { dpr: 2, tier: 'high' },
  { dpr: 1.5, tier: 'medium' },
  { dpr: 1.25, tier: 'low' },
  { dpr: 1, tier: 'low' },
];

const SLOW_MS = 18;
const FAST_MS = 11;
const DOWN_AFTER_MS = 2000;
const UP_AFTER_MS = 6000;
/** EMA smoothing per sample; about a 0.3 s window at 60 fps. */
const ALPHA = 0.06;

export class QualityManager {
  private index: number;
  private readonly ceiling: number;
  private ema = 16.7;
  private slowFor = 0;
  private fastFor = 0;
  private skip = 0;

  constructor(
    deviceDpr: number,
    private readonly apply: (dpr: number) => void,
  ) {
    // Never render above the device's own ratio.
    const first = STEPS.findIndex((s) => s.dpr <= deviceDpr + 1e-3);
    this.ceiling = first === -1 ? STEPS.length - 1 : first;
    this.index = this.ceiling;
  }

  get dpr(): number {
    return STEPS[this.index]?.dpr ?? 1;
  }

  get tier(): QualityTier {
    return STEPS[this.index]?.tier ?? 'low';
  }

  get frameMs(): number {
    return this.ema;
  }

  /** Ignore the next few frames (after a load, resize or tab switch). */
  settle(frames = 30): void {
    this.skip = frames;
    this.slowFor = 0;
    this.fastFor = 0;
  }

  sample(frameMs: number): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    // A long gap is a hiccup (GC, tab switch), not a trend.
    const ms = Math.min(frameMs, 100);
    this.ema += (ms - this.ema) * ALPHA;
    if (this.ema > SLOW_MS) {
      this.slowFor += ms;
      this.fastFor = 0;
    } else if (this.ema < FAST_MS) {
      this.fastFor += ms;
      this.slowFor = 0;
    } else {
      this.slowFor = 0;
      this.fastFor = 0;
    }
    if (this.slowFor > DOWN_AFTER_MS && this.index < STEPS.length - 1) this.step(1);
    else if (this.fastFor > UP_AFTER_MS && this.index > this.ceiling) this.step(-1);
  }

  private step(direction: 1 | -1): void {
    this.index += direction;
    this.apply(this.dpr);
    this.settle(20);
  }
}

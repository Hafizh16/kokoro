import { clamp, easeInCubic, easeOutCubic } from '../motion/damp';
import type { Rng } from '../motion/rng';

export interface BlinkTiming {
  /** Median gap between spontaneous blinks, s. */
  readonly medianInterval: number;
  /** Log-space spread of the gaps. */
  readonly sigma: number;
  readonly minInterval: number;
  readonly maxInterval: number;
  readonly doubleChance: number;
  /** Onset-to-onset gap of a double blink, s. */
  readonly doubleGap: readonly [number, number];
  readonly close: number;
  readonly hold: readonly [number, number];
  readonly open: number;
  /** A triggered blink is skipped if one started less than this long ago, s. */
  readonly refractory: number;
}

export const BLINK_TIMING: BlinkTiming = {
  medianInterval: 3.2,
  sigma: 0.42,
  minInterval: 1,
  maxInterval: 9,
  doubleChance: 0.12,
  doubleGap: [0.18, 0.26],
  close: 0.07,
  hold: [0.03, 0.05],
  open: 0.15,
  refractory: 0.6,
};

interface ActiveBlink {
  start: number;
  from: number;
  hold: number;
}

/**
 * Spontaneous and triggered blinks (DESIGN §7.5). Lids close fast with an ease-in,
 * hold briefly and reopen more slowly; a second blink of a double starts while the
 * first is still reopening, from wherever the lid is, so it reads as a flutter.
 */
export class Blinker {
  /** Lid closure, 0 open … 1 closed. */
  value = 0;
  /** Spontaneous blinks started, doubles counted once. */
  blinks = 0;
  doubles = 0;
  private time = 0;
  private next: number;
  private active: ActiveBlink | null = null;
  private pendingSecond: number | null = null;
  private lastStart = -Infinity;

  constructor(
    private readonly rng: Rng,
    private readonly timing: BlinkTiming = BLINK_TIMING,
  ) {
    // The first blink comes almost at once, so she arrives rather than pops in (DESIGN §9.4).
    this.next = rng.range(0.35, 0.7);
  }

  drawInterval(): number {
    const t = this.timing;
    return clamp(this.rng.logNormal(t.medianInterval, t.sigma), t.minInterval, t.maxInterval);
  }

  /** Blinks now (after a short reflex latency) unless one just happened. */
  trigger(): void {
    if (this.time - this.lastStart < this.timing.refractory || this.active) return;
    this.next = this.time + this.rng.range(0.02, 0.07);
  }

  update(dt: number): number {
    this.time += dt;
    if (this.pendingSecond !== null && this.time >= this.pendingSecond) {
      this.pendingSecond = null;
      this.begin();
    } else if (this.pendingSecond === null && this.active === null && this.time >= this.next) {
      this.blinks++;
      if (this.rng.chance(this.timing.doubleChance)) {
        this.doubles++;
        const minGap = this.timing.close + this.timing.hold[1] + 0.04;
        this.pendingSecond = this.time + Math.max(minGap, this.rng.range(this.timing.doubleGap[0], this.timing.doubleGap[1]));
      }
      this.begin();
      this.next = this.time + this.drawInterval();
    }
    this.value = this.shape();
    return this.value;
  }

  private begin(): void {
    this.active = { start: this.time, from: this.value, hold: this.rng.range(this.timing.hold[0], this.timing.hold[1]) };
    this.lastStart = this.time;
  }

  private shape(): number {
    const blink = this.active;
    if (!blink) return 0;
    const { close, open } = this.timing;
    const t = this.time - blink.start;
    if (t < close) return blink.from + (1 - blink.from) * easeInCubic(t / close);
    if (t < close + blink.hold) return 1;
    const u = (t - close - blink.hold) / open;
    if (u >= 1) {
      this.active = null;
      return 0;
    }
    return 1 - easeOutCubic(u);
  }
}

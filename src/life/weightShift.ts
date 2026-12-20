import { easeInOutCubic } from '../motion/damp';
import { SmoothNoise } from '../motion/noise';
import type { Rng } from '../motion/rng';

/**
 * Weight shifts as events (DESIGN §7.4): every 8–20 s she moves her weight to the
 * other leg over about 1.4 s. `side` is −1 (her right leg) … +1 (her left leg).
 * Between events a slow two-octave noise keeps her from freezing.
 */
export class WeightShift {
  side: number;
  /** Small continuous sway in [−1, 1]. */
  sway = 0;
  private time = 0;
  private next: number;
  private from: number;
  private to: number;
  private start = -Infinity;
  private forced = false;
  private duration = 1.4;
  private readonly noise: SmoothNoise;

  constructor(private readonly rng: Rng) {
    this.side = rng.sign() * rng.range(0.5, 0.9);
    this.from = this.side;
    this.to = this.side;
    this.next = rng.range(5, 12);
    this.noise = new SmoothNoise(Math.floor(rng.next() * 1e9), 0.11);
  }

  /** Forces the next shift to start now, for tests and reactions. */
  /** Starts a shift onto the other leg now (never a settle to the middle). */
  shiftNow(): void {
    this.next = this.time;
    this.forced = true;
  }

  update(dt: number): number {
    this.time += dt;
    if (this.time >= this.next) {
      this.from = this.side;
      // Usually the other leg; sometimes a settle back toward the middle.
      const settle = !this.forced && this.rng.chance(0.18);
      this.forced = false;
      this.to = settle ? this.rng.range(-0.25, 0.25) : -Math.sign(this.side || 1) * this.rng.range(0.55, 1);
      this.start = this.time;
      this.duration = this.rng.vary(1.4, 0.2);
      this.next = this.time + this.rng.range(8, 20);
    }
    const k = easeInOutCubic((this.time - this.start) / this.duration);
    this.side = this.from + (this.to - this.from) * k;
    this.sway = this.noise.at(this.time);
    return this.side;
  }
}

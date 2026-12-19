import { clamp, easeInOutSine } from '../motion/damp';
import type { Rng } from '../motion/rng';

/** Resting breaths per minute (DESIGN §7.3). */
export const REST_BPM = 14;
const INHALE = 0.4;

/**
 * The breathing envelope: 0 fully out, 1 fully in. Inhale takes 40 % of a cycle with
 * a sine ease; the exhale starts gently and trails off with a long tail. Every cycle's
 * length is drawn afresh (±15 %), so it never loops exactly.
 */
export function breathCurve(phase: number): number {
  const p = phase - Math.floor(phase);
  if (p < INHALE) return easeInOutSine(p / INHALE);
  const u = (p - INHALE) / (1 - INHALE);
  return 1 - easeInOutSine(u ** 0.7);
}

export class Breath {
  value = 0;
  phase = 0;
  private cycle: number;
  private excitePeak = 0;
  private exciteAge = 0;
  private recovery = 8;

  constructor(private readonly rng: Rng) {
    this.cycle = this.drawCycle();
    this.phase = rng.next();
  }

  /** Current rate in breaths per minute, including any excitement. */
  get bpm(): number {
    return (60 / this.cycle) * this.rateScale();
  }

  /** Quickens breathing (e.g. after a surprise), easing back over `recoverSeconds`. */
  excite(bpm = 22, recoverSeconds = 8): void {
    this.excitePeak = Math.max(this.excitement(), clamp(bpm / REST_BPM - 1, 0, 2));
    this.exciteAge = 0;
    this.recovery = Math.max(0.1, recoverSeconds);
  }

  update(dt: number): number {
    this.exciteAge += dt;
    this.phase += (dt / this.cycle) * this.rateScale();
    if (this.phase >= 1) {
      this.phase -= Math.floor(this.phase);
      this.cycle = this.drawCycle();
    }
    this.value = breathCurve(this.phase);
    return this.value;
  }

  private excitement(): number {
    return this.excitePeak * (1 - easeInOutSine(this.exciteAge / this.recovery));
  }

  private rateScale(): number {
    return 1 + this.excitement();
  }

  private drawCycle(): number {
    return this.rng.vary(60 / REST_BPM, 0.15);
  }
}

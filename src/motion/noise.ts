/**
 * Smooth 1-D value noise. Two octaves give the slow, never-repeating wander that
 * idle sway needs; uniform white-noise jitter is never used (DESIGN §7.1).
 */

function hash(i: number, seed: number): number {
  let h = Math.imul(i ^ seed, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Value noise in [−1, 1], C2-smooth, period-free. */
export function valueNoise(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash(i, seed);
  const b = hash(i + 1, seed);
  return a + (b - a) * fade(f);
}

export class SmoothNoise {
  constructor(
    private readonly seed: number,
    /** Base frequency in Hz. */
    private readonly frequency: number,
  ) {}

  /** Two octaves at time `t` seconds, roughly in [−1, 1]. */
  at(t: number): number {
    const x = t * this.frequency;
    return 0.68 * valueNoise(x, this.seed) + 0.32 * valueNoise(x * 2.13 + 17.31, this.seed ^ 0x5bd1e995);
  }
}

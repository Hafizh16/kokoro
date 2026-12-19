import { describe, expect, it } from 'vitest';
import { softClamp } from '../src/motion/damp';
import { SmoothNoise } from '../src/motion/noise';
import { Rng } from '../src/motion/rng';
import { omegaForHalfLife, Spring, stepSpring } from '../src/motion/spring';

function run(hz: number, zeta: number, seconds: number): number {
  const s = new Spring(0.2, zeta, 0);
  s.target = 1;
  const dt = 1 / hz;
  for (let t = 0; t < seconds - 1e-9; t += dt) s.update(dt);
  return s.value;
}

describe('springs', () => {
  for (const zeta of [0.6, 0.85, 1, 1.4]) {
    it(`give the same result at 30, 60 and 120 Hz (ζ = ${zeta})`, () => {
      const a = run(30, zeta, 0.5);
      expect(run(60, zeta, 0.5)).toBeCloseTo(a, 6);
      expect(run(120, zeta, 0.5)).toBeCloseTo(a, 6);
    });
  }

  it('cover half the distance in the half-life when critically damped', () => {
    expect(run(60, 1, 0.2)).toBeCloseTo(0.5, 3);
  });

  it('overshoot a little when under-damped, never when critical', () => {
    const peak = (zeta: number): number => {
      const s = new Spring(0.2, zeta, 0);
      s.target = 1;
      let max = 0;
      for (let i = 0; i < 240; i++) max = Math.max(max, s.update(1 / 120));
      return max;
    };
    expect(peak(0.85)).toBeGreaterThan(1.001);
    expect(peak(0.85)).toBeLessThan(1.05);
    expect(peak(1)).toBeLessThanOrEqual(1);
  });

  it('stay finite and settled after a huge step', () => {
    const state = { value: 0, velocity: 50 };
    stepSpring(state, 1, omegaForHalfLife(0.05), 0.85, 30);
    expect(state.value).toBeCloseTo(1, 6);
    expect(Number.isFinite(state.velocity)).toBe(true);
  });

  it('accept impulses', () => {
    const s = new Spring(0.25, 0.85, 0);
    s.impulse(2);
    const moved = s.update(1 / 60);
    expect(moved).toBeGreaterThan(0);
    for (let i = 0; i < 300; i++) s.update(1 / 60);
    expect(s.value).toBeCloseTo(0, 4);
  });
});

describe('Rng', () => {
  it('is reproducible from a seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });

  it('draws log-normal values around the median', () => {
    const rng = new Rng(7);
    const draws = Array.from({ length: 10_000 }, () => rng.logNormal(3.2, 0.45)).sort((x, y) => x - y);
    expect(draws[5000]).toBeGreaterThan(3.0);
    expect(draws[5000]).toBeLessThan(3.4);
  });
});

describe('SmoothNoise', () => {
  it('stays in range and changes smoothly', () => {
    const n = new SmoothNoise(3, 0.2);
    let previous = n.at(0);
    let maxStep = 0;
    for (let t = 1 / 60; t < 60; t += 1 / 60) {
      const v = n.at(t);
      expect(Math.abs(v)).toBeLessThanOrEqual(1);
      maxStep = Math.max(maxStep, Math.abs(v - previous));
      previous = v;
    }
    expect(maxStep).toBeLessThan(0.05);
  });
});

describe('softClamp', () => {
  it('is nearly linear near zero and never exceeds the limit', () => {
    expect(softClamp(0.1, 1)).toBeCloseTo(0.0997, 3);
    expect(softClamp(50, 1)).toBeLessThanOrEqual(1);
    expect(softClamp(-50, 1)).toBeGreaterThanOrEqual(-1);
  });
});

import { describe, expect, it } from 'vitest';
import { BLINK_TIMING, Blinker } from '../src/life/blink';
import { Breath, breathCurve } from '../src/life/breath';
import { IdleGaze } from '../src/life/gaze';
import { LOOK_LIMITS, LookAt } from '../src/life/lookAt';
import { WeightShift } from '../src/life/weightShift';
import { Rng } from '../src/motion/rng';

const DEG = Math.PI / 180;

describe('Blinker', () => {
  it('blinks within a moment of arriving', () => {
    const blinker = new Blinker(new Rng(1));
    for (let i = 0; i < 48; i++) blinker.update(1 / 60);
    expect(blinker.blinks).toBe(1);
  });

  it('draws intervals log-normally around a 3.2 s median, clamped to 1–9 s', () => {
    const blinker = new Blinker(new Rng(11));
    const draws = Array.from({ length: 10_000 }, () => blinker.drawInterval()).sort((a, b) => a - b);
    const median = draws[5000] ?? 0;
    expect(median).toBeGreaterThan(3.0);
    expect(median).toBeLessThan(3.4);
    expect(draws[0]).toBeGreaterThanOrEqual(BLINK_TIMING.minInterval);
    expect(draws.at(-1)).toBeLessThanOrEqual(BLINK_TIMING.maxInterval);
    // Right-skewed, like real blink gaps: the mean sits above the median.
    const mean = draws.reduce((s, x) => s + x, 0) / draws.length;
    expect(mean).toBeGreaterThan(median);
    // Not a metronome: the middle half spans well over a second.
    expect((draws[7500] ?? 0) - (draws[2500] ?? 0)).toBeGreaterThan(1.2);
  });

  it('makes about 12 % of blinks doubles', () => {
    const blinker = new Blinker(new Rng(5));
    while (blinker.blinks < 10_000) blinker.update(1 / 60);
    const rate = blinker.doubles / blinker.blinks;
    expect(rate).toBeGreaterThan(0.1);
    expect(rate).toBeLessThan(0.14);
  });

  it('closes faster than it opens, and reaches fully closed', () => {
    const blinker = new Blinker(new Rng(3));
    const trace: number[] = [];
    for (let i = 0; i < 60 * 12 && blinker.blinks < 1; i++) blinker.update(1 / 240);
    for (let i = 0; i < 240; i++) trace.push(blinker.update(1 / 240));
    const closedAt = trace.indexOf(1);
    expect(closedAt).toBeGreaterThan(-1);
    const reopenedAt = trace.findIndex((v, i) => i > closedAt && v === 0);
    const closing = closedAt;
    const opening = reopenedAt - trace.lastIndexOf(1);
    expect(opening).toBeGreaterThan(closing);
  });

  it('blinks soon after a trigger, but not twice in a row', () => {
    const blinker = new Blinker(new Rng(8));
    // Past the arrival blink and its refractory window; the next spontaneous one is ≥ 1 s away.
    while (blinker.blinks < 1) blinker.update(1 / 60);
    for (let i = 0; i < 42; i++) blinker.update(1 / 60);
    const before = blinker.blinks;
    blinker.trigger();
    for (let i = 0; i < 9; i++) blinker.update(1 / 60);
    expect(blinker.blinks).toBe(before + 1);
    for (let i = 0; i < 12; i++) blinker.update(1 / 60);
    blinker.trigger();
    for (let i = 0; i < 9; i++) blinker.update(1 / 60);
    expect(blinker.blinks).toBe(before + 1);
  });

  it('is the same at 30 and 120 Hz in the long run', () => {
    const count = (hz: number): number => {
      const b = new Blinker(new Rng(21));
      for (let t = 0; t < 600; t += 1 / hz) b.update(1 / hz);
      return b.blinks;
    };
    expect(Math.abs(count(30) - count(120))).toBeLessThanOrEqual(2);
  });
});

describe('Breath', () => {
  it('inhales in 40 % of the cycle and exhales with zero velocity at the turns', () => {
    expect(breathCurve(0)).toBeCloseTo(0, 6);
    expect(breathCurve(0.4)).toBeCloseTo(1, 6);
    expect(breathCurve(0.2)).toBeCloseTo(0.5, 6);
    const e = 1e-4;
    // Peak slope is about 4 per cycle; at the turns it is a few per cent of that.
    expect(Math.abs(breathCurve(0.4 + e) - breathCurve(0.4)) / e).toBeLessThan(0.2);
    expect(Math.abs(breathCurve(1 - e) - breathCurve(1)) / e).toBeLessThan(0.5);
    // Long tail: halfway through the exhale she has let out more than half.
    expect(breathCurve(0.7)).toBeLessThan(0.5);
  });

  it('runs near 14 breaths a minute and quickens when excited, then recovers', () => {
    const breath = new Breath(new Rng(2));
    expect(breath.bpm).toBeGreaterThan(11);
    expect(breath.bpm).toBeLessThan(17);
    const rest = breath.bpm;
    breath.excite(22, 8);
    expect(breath.bpm).toBeGreaterThan(rest * 1.4);
    for (let i = 0; i < 60 * 9; i++) breath.update(1 / 60);
    expect(breath.bpm).toBeLessThan(17);
  });
});

describe('WeightShift', () => {
  it('shifts as events every 8–20 s, settling between them', () => {
    const shift = new WeightShift(new Rng(4));
    const sides: number[] = [];
    for (let i = 0; i < 60 * 120; i++) sides.push(shift.update(1 / 60));
    let changes = 0;
    for (let i = 1; i < sides.length; i++) if (Math.abs((sides[i] ?? 0) - (sides[i - 1] ?? 0)) > 1e-6) changes++;
    // Moving only during shifts (~1.4 s each): a small fraction of the time.
    expect(changes / sides.length).toBeLessThan(0.3);
    expect(Math.max(...sides.map(Math.abs))).toBeLessThanOrEqual(1);
    const flips = sides.filter((s, i) => i > 0 && Math.sign(s) !== Math.sign(sides[i - 1] ?? 0)).length;
    expect(flips).toBeGreaterThanOrEqual(3);
  });
});

describe('IdleGaze', () => {
  it('makes small saccades often and larger glances now and then', () => {
    const gaze = new IdleGaze(new Rng(9));
    const jumps: number[] = [];
    for (let i = 0; i < 60 * 120; i++) {
      gaze.update(1 / 60);
      if (gaze.jump > 0) jumps.push(gaze.jump / DEG);
      gaze.jump = 0;
    }
    const micro = jumps.filter((j) => j < 5).length;
    const glances = jumps.filter((j) => j >= 6).length;
    expect(micro).toBeGreaterThan(40);
    expect(glances).toBeGreaterThan(8);
    expect(Math.max(...jumps)).toBeLessThan(20);
  });

  it('does not glance away while engaged', () => {
    const gaze = new IdleGaze(new Rng(9));
    gaze.setEngaged(true);
    let largest = 0;
    for (let i = 0; i < 60 * 60; i++) largest = Math.max(largest, Math.abs(gaze.update(1 / 60).headYaw));
    expect(largest).toBe(0);
  });
});

function settle(look: LookAt, yaw: number, pitch: number, seconds = 2): void {
  for (let i = 0; i < seconds * 60; i++) look.update(1 / 60, yaw, pitch);
}

describe('LookAt', () => {
  it('splits a small look mostly to the head and neck, with the eyes keeping a share', () => {
    const look = new LookAt();
    settle(look, 10 * DEG, 0);
    const p = look.pose;
    const carried = p.headYaw + p.neckYaw + p.bodyYaw;
    expect(p.bodyYaw).toBeCloseTo(0, 6);
    // The eyes' soft clamp gives up a few hundredths of a degree.
    expect(carried + p.eyeYaw).toBeCloseTo(10 * DEG, 2);
    expect(p.eyeYaw).toBeGreaterThan(1 * DEG);
    expect(p.headYaw / p.neckYaw).toBeCloseTo(1.5, 1);
    expect(p.headRoll).toBeCloseTo(carried * LOOK_LIMITS.rollPerYaw, 6);
  });

  it('brings the upper body in only for big yaws, up to 10°', () => {
    const look = new LookAt();
    settle(look, 20 * DEG, 0);
    expect(Math.abs(look.pose.bodyYaw)).toBeLessThan(1e-6);
    settle(look, 60 * DEG, 0);
    expect(look.pose.bodyYaw).toBeGreaterThan(3 * DEG);
    expect(look.pose.bodyYaw).toBeLessThanOrEqual(10 * DEG);
  });

  it('never exceeds natural limits, even for targets behind her', () => {
    const look = new LookAt();
    for (const [yaw, pitch] of [
      [170, 0],
      [-170, 0],
      [0, 89],
      [0, -89],
      [120, 70],
    ] as const) {
      settle(look, yaw * DEG, pitch * DEG);
      const p = look.pose;
      expect(Math.abs(p.headYaw + p.neckYaw)).toBeLessThanOrEqual(LOOK_LIMITS.headYaw + 1e-6);
      expect(p.headPitch + p.neckPitch).toBeLessThanOrEqual(LOOK_LIMITS.headPitchUp + 1e-6);
      expect(p.headPitch + p.neckPitch).toBeGreaterThanOrEqual(-LOOK_LIMITS.headPitchDown - 1e-6);
      expect(Math.abs(p.eyeYaw)).toBeLessThanOrEqual(LOOK_LIMITS.eyeYaw + 1e-6);
      expect(Math.abs(p.eyePitch)).toBeLessThanOrEqual(LOOK_LIMITS.eyePitch + 1e-6);
      expect(Math.abs(p.bodyYaw)).toBeLessThanOrEqual(LOOK_LIMITS.bodyMax + 1e-6);
    }
  });

  it('lets the eyes lead and the head follow on a jump, without discontinuities in the head', () => {
    const look = new LookAt();
    settle(look, 0, 0);
    let previousHead = look.pose.headYaw;
    let maxHeadStep = 0;
    const eyesAt: number[] = [];
    const headAt: number[] = [];
    for (let i = 0; i < 60; i++) {
      look.update(1 / 60, 30 * DEG, 0);
      maxHeadStep = Math.max(maxHeadStep, Math.abs(look.pose.headYaw - previousHead));
      previousHead = look.pose.headYaw;
      eyesAt.push(look.pose.eyeYaw);
      headAt.push(look.pose.headYaw);
    }
    expect(look.jump).toBeGreaterThan(LOOK_LIMITS.saccade);
    // After 50 ms the eyes have moved most of their way; the head has barely started.
    expect(eyesAt[2]).toBeGreaterThan(8 * DEG);
    expect(headAt[2]).toBeLessThan(4 * DEG);
    // Then the eyes come back toward centre as the head arrives.
    expect(eyesAt.at(-1)).toBeLessThan(Math.max(...eyesAt));
    expect(maxHeadStep).toBeLessThan(2.5 * DEG);
  });

  it('slides smoothly for small moves instead of jumping', () => {
    const look = new LookAt();
    settle(look, 0, 0);
    look.update(1 / 60, 3 * DEG, 0);
    expect(look.jump).toBe(0);
    expect(look.pose.eyeYaw).toBeLessThan(3 * DEG);
  });

  it('gives the same pose at 30, 60 and 120 Hz', () => {
    const run = (hz: number): number => {
      const look = new LookAt();
      for (let i = 0; i < hz * 0.5; i++) look.update(1 / hz, 25 * DEG, 8 * DEG);
      return look.pose.headYaw;
    };
    expect(run(30)).toBeCloseTo(run(120), 2);
    expect(run(60)).toBeCloseTo(run(120), 2);
  });
});

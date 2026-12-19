import { describe, expect, it } from 'vitest';
import { QualityManager } from '../src/stage/quality';

function feed(q: QualityManager, ms: number, seconds: number): void {
  for (let t = 0; t < seconds * 1000; t += ms) q.sample(ms);
}

describe('QualityManager', () => {
  it('never starts above the device pixel ratio', () => {
    expect(new QualityManager(1.5, () => undefined).dpr).toBe(1.5);
    expect(new QualityManager(3, () => undefined).dpr).toBe(2);
    expect(new QualityManager(1, () => undefined).dpr).toBe(1);
  });

  it('steps down after sustained slow frames, not after a hiccup', () => {
    const applied: number[] = [];
    const q = new QualityManager(2, (dpr) => applied.push(dpr));
    feed(q, 16, 1);
    q.sample(250);
    feed(q, 16, 1);
    expect(applied).toEqual([]);
    feed(q, 25, 3);
    expect(applied[0]).toBe(1.5);
  });

  it('steps back up only after a longer fast stretch', () => {
    const applied: number[] = [];
    const q = new QualityManager(2, (dpr) => applied.push(dpr));
    feed(q, 30, 3);
    expect(q.dpr).toBe(1.5);
    feed(q, 8, 3);
    expect(q.dpr).toBe(1.5);
    feed(q, 8, 5);
    expect(q.dpr).toBe(2);
  });
});

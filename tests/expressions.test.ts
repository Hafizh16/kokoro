import { describe, expect, it } from 'vitest';
import { ExpressionLayer, MorphMixer, PREVIEW_TIMING } from '../src/life/expressions';
import type { MorphPanel } from '../src/loading/morphPanels';

const DT = 1 / 60;

function run(layer: ExpressionLayer, seconds: number): number[][] {
  const frames: number[][] = [];
  for (let t = 0; t < seconds; t += DT) {
    const w = layer.update(DT);
    frames.push([w.get(0) ?? 0, w.get(1) ?? 0, w.get(2) ?? 0]);
  }
  return frames;
}

describe('ExpressionLayer', () => {
  it('glides a pin to its slider value and holds it', () => {
    const layer = new ExpressionLayer();
    layer.pin(1, 0.6);
    const frames = run(layer, 1);
    expect(frames[0]?.[1]).toBeLessThan(0.3);
    expect(frames.at(-1)?.[1]).toBeCloseTo(0.6, 3);
    expect(layer.pinned(1)).toBe(0.6);
    expect(layer.pinnedMorphs).toEqual([1]);
  });

  it('lets Clear all fade pins out rather than snap', () => {
    const layer = new ExpressionLayer();
    layer.pin(0, 1);
    layer.pin(2, 0.5);
    run(layer, 1);
    layer.clear();
    const frames = run(layer, 1);
    expect(frames[0]?.[0]).toBeGreaterThan(0.8);
    expect(frames.at(-1)).toEqual([0, 0, 0]);
    expect(layer.pinnedMorphs).toEqual([]);
  });

  it('previews: in, hold, out', () => {
    const layer = new ExpressionLayer();
    layer.preview(0);
    const frames = run(layer, PREVIEW_TIMING.attack + PREVIEW_TIMING.hold + PREVIEW_TIMING.release + 0.2).map((f) => f[0] ?? 0);
    const peak = frames.findIndex((v) => v >= 0.999);
    expect(peak).toBeGreaterThan(3);
    expect(frames.at(-1)).toBe(0);
    for (let i = 1; i < frames.length; i++) expect(Math.abs((frames[i] ?? 0) - (frames[i - 1] ?? 0))).toBeLessThan(0.2);
    expect(layer.previewing).toBeNull();
  });

  it('fades the old preview when a new one starts', () => {
    const layer = new ExpressionLayer();
    layer.preview(0);
    run(layer, 0.5);
    layer.preview(1);
    expect(layer.previewing).toBe(1);
    const frames = run(layer, 0.3);
    expect(frames[0]?.[0]).toBeGreaterThan(0.9);
    expect(frames.at(-1)?.[0]).toBe(0);
    expect(frames.at(-1)?.[1]).toBeGreaterThan(0.9);
  });

  it('reports which panels it holds, to pause blinking', () => {
    const panels: MorphPanel[] = ['eye', 'mouth', 'brow'];
    const layer = new ExpressionLayer();
    layer.pin(1, 1);
    run(layer, 0.5);
    expect(layer.holds(panels, 'eye', 0.3)).toBe(false);
    layer.pin(0, 0.8);
    run(layer, 0.5);
    expect(layer.holds(panels, 'eye', 0.3)).toBe(true);
  });
});

describe('MorphMixer', () => {
  const panels: MorphPanel[] = ['mouth', 'mouth', 'eye', 'brow', 'other', 'other'];

  it('keeps each face panel within 1 and leaves other morphs alone', () => {
    const mix = new MorphMixer(panels);
    mix.begin();
    mix.add(0, 0.6);
    mix.add(1, 0.9);
    mix.add(2, 0.7);
    mix.add(4, 0.8);
    mix.add(5, 0.9);
    const out = mix.resolve(new Map());
    expect((out.get(0) ?? 0) + (out.get(1) ?? 0)).toBeCloseTo(1, 6);
    expect(out.get(1)).toBeCloseTo(0.6, 6);
    expect(out.get(2)).toBeCloseTo(0.7, 6);
    expect(out.get(4)).toBeCloseTo(0.8, 6);
    expect(out.get(5)).toBeCloseTo(0.9, 6);
  });

  it('sums layers on one morph, clamped, and lets pins win by max', () => {
    const mix = new MorphMixer(panels);
    mix.begin();
    mix.add(3, 0.7);
    mix.add(3, 0.6);
    mix.add(2, 0.2);
    const out = mix.resolve(new Map([[2, 0.9], [4, 0.4]]));
    expect(out.get(3)).toBe(1);
    expect(out.get(2)).toBe(0.9);
    expect(out.get(4)).toBe(0.4);
  });
});

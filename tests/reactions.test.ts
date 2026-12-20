import { describe, expect, it } from 'vitest';
import { Rng } from '../src/motion/rng';
import { classifyHit, dominantBone, type Region, type RegionRig } from '../src/life/regions';
import { DEBOUNCE, ReactionPlayer, ReactionSelector, resolveRecipes, type ReactionId } from '../src/life/reactions';
import type { MorphChannel } from '../src/rig/nameMap';

/** Aigis's expression channels (no blush, no surprised eyes). */
const AIGIS: Partial<Record<MorphChannel, number>> = {
  a: 0, i: 2, u: 3, e: 4, o: 5, n: 6, mouthOmega: 8, mouthFrown: 7,
  browSerious: 9, browTroubled: 12, browSmile: 15, browAngry: 18, browUp: 21, browDown: 24,
  blink: 27, blinkL: 28, blinkR: 29, smileEyes: 30, winkL: 31, winkR: 32,
};
const ALL: ReadonlySet<ReactionId> = new Set(['pleased', 'surprised', 'shy', 'pout', 'flustered', 'nod']);
const REGIONS: Region[] = ['head', 'face', 'hand', 'body'];

describe('classifyHit', () => {
  // 0 root, 1 upper body, 2 neck, 3 head, 4 eye, 5 hair, 6 arm, 7 wrist, 8 finger, 9 headphone
  const rig: RegionRig = { parents: [-1, 0, 1, 2, 3, 3, 1, 6, 7, 3], head: 3, wrists: [7], hair: new Set([5]) };

  it('splits the head into face and head by facing and the brow line', () => {
    expect(classifyHit(rig, { bone: 3, facing: 0.9, aboveBrows: false, inFace: false })).toBe('face');
    expect(classifyHit(rig, { bone: 4, facing: 0.8, aboveBrows: false, inFace: false })).toBe('face');
    expect(classifyHit(rig, { bone: 3, facing: 0.9, aboveBrows: true, inFace: false })).toBe('head');
    expect(classifyHit(rig, { bone: 3, facing: -0.7, aboveBrows: false, inFace: false })).toBe('head');
    expect(classifyHit(rig, { bone: 9, facing: 0.1, aboveBrows: false, inFace: false })).toBe('head');
  });

  it('treats hair as head, unless a strand hangs in front of the face', () => {
    expect(classifyHit(rig, { bone: 5, facing: 0.95, aboveBrows: false, inFace: false })).toBe('head');
    expect(classifyHit(rig, { bone: 5, facing: 0.95, aboveBrows: true, inFace: false })).toBe('head');
    expect(classifyHit(rig, { bone: 5, facing: 0.9, aboveBrows: false, inFace: true })).toBe('face');
    expect(classifyHit(rig, { bone: 5, facing: -0.9, aboveBrows: false, inFace: true })).toBe('head');
  });

  it('maps wrists and fingers to hand, and the rest to body', () => {
    expect(classifyHit(rig, { bone: 7, facing: 0, aboveBrows: false, inFace: false })).toBe('hand');
    expect(classifyHit(rig, { bone: 8, facing: 0, aboveBrows: false, inFace: false })).toBe('hand');
    expect(classifyHit(rig, { bone: 6, facing: 0, aboveBrows: false, inFace: false })).toBe('body');
    expect(classifyHit(rig, { bone: 1, facing: 1, aboveBrows: false, inFace: false })).toBe('body');
  });

  it('finds the dominant bone over a triangle', () => {
    // Three vertices, four influences each.
    const indices = [3, 2, 0, 0, 3, 0, 0, 0, 2, 3, 0, 0];
    const weights = [0.6, 0.4, 0, 0, 1, 0, 0, 0, 0.7, 0.3, 0, 0];
    expect(dominantBone(indices, weights)).toBe(3);
    expect(dominantBone([1, 2], [0, 0])).toBe(-1);
  });
});

describe('resolveRecipes', () => {
  it('uses fallbacks for missing morphs and keeps every reaction on Aigis', () => {
    const r = resolveRecipes(AIGIS);
    expect([...r.keys()].sort()).toEqual(['flustered', 'nod', 'pleased', 'pout', 'shy', 'surprised']);
    const surprised = r.get('surprised');
    expect(surprised?.channels.map((c) => c.channel)).toEqual(['browUp', 'o', 'browSmile', 'mouthOmega']);
  });

  it('drops reactions whose essential channels are all missing, keeping the motion-only nod', () => {
    const r = resolveRecipes({ a: 0 });
    expect([...r.keys()].sort()).toEqual(['nod', 'surprised']);
    expect(resolveRecipes({}).has('nod')).toBe(true);
    expect(resolveRecipes({}).size).toBe(1);
  });
});

describe('ReactionSelector', () => {
  it('never plays the same reaction twice in a row over 1,000 taps', () => {
    const rng = new Rng(17);
    const s = new ReactionSelector(rng, ALL);
    let now = 0;
    let previous: ReactionId | null = null;
    const seen = new Set<ReactionId>();
    for (let i = 0; i < 1000; i++) {
      now += rng.range(0.4, 6);
      const id = s.choose(REGIONS[i % 4] ?? 'body', now);
      expect(id).not.toBeNull();
      expect(id).not.toBe(previous);
      if (id) seen.add(id);
      previous = id;
    }
    expect(seen.size).toBeGreaterThanOrEqual(5);
  });

  it('follows the region table', () => {
    const counts = (region: Region): Record<string, number> => {
      const s = new ReactionSelector(new Rng(3), ALL);
      const c: Record<string, number> = {};
      for (let i = 0; i < 600; i++) {
        const id = s.choose(region, i * 10) ?? 'none';
        c[id] = (c[id] ?? 0) + 1;
      }
      return c;
    };
    const head = counts('head');
    expect(head.pleased ?? 0).toBeGreaterThan(250);
    expect(head.pout ?? 0).toBe(0);
    const hand = counts('hand');
    expect(hand.shy ?? 0).toBeGreaterThan(250);
    expect(counts('body').pout ?? 0).toBeGreaterThan(200);
  });

  it('only picks reactions the model can do, falling back to a nod', () => {
    const s = new ReactionSelector(new Rng(1), new Set<ReactionId>(['surprised', 'nod']));
    const picks = [0, 1, 2, 3, 4, 5].map((i) => s.choose('head', i * 10));
    expect(new Set(picks)).toEqual(new Set(['surprised', 'nod']));
    const nothing = new ReactionSelector(new Rng(1), new Set<ReactionId>(['nod']));
    expect(nothing.choose('body', 0)).toBe('nod');
  });

  it('escalates on three quick taps, then calms down', () => {
    const s = new ReactionSelector(new Rng(5), ALL);
    expect(s.choose('face', 0)).not.toBe('flustered');
    expect(s.choose('face', 1)).not.toBe('flustered');
    expect(s.choose('face', 2)).toBe('flustered');
    // The count restarts, and she stays calm for a while however fast the taps come.
    const burst = [2.6, 3.2, 3.8, 4.4, 5, 5.6, 6.2, 6.8, 7.4, 8, 8.6, 9.2].map((t) => s.choose('face', t));
    expect(burst).not.toContain('flustered');
    expect(s.escalation(2.6)).toBeGreaterThan(0);
    // Once the cooldown has passed, three quick taps work again.
    const later = [13, 13.5, 14].map((t) => s.choose('face', t));
    expect(later[2]).toBe('flustered');
  });

  it('lets the escalation decay after 4 s', () => {
    const s = new ReactionSelector(new Rng(5), ALL);
    const picks = [0, 2.5, 5, 7.5, 10, 12.5].map((t) => s.choose('body', t));
    // Taps 2.5 s apart: never three inside one 4 s window.
    expect(picks).not.toContain('flustered');
    expect(s.escalation(30)).toBe(0);
  });

  it('ignores taps inside the debounce window, and interrupts after it', () => {
    const s = new ReactionSelector(new Rng(9), ALL);
    expect(s.choose('head', 10)).not.toBeNull();
    expect(s.choose('head', 10 + DEBOUNCE - 0.05)).toBeNull();
    expect(s.choose('head', 10 + DEBOUNCE + 0.05)).not.toBeNull();
  });
});

describe('ReactionPlayer', () => {
  const recipes = resolveRecipes(AIGIS);
  const get = (id: ReactionId) => {
    const r = recipes.get(id);
    if (!r) throw new Error(id);
    return r;
  };

  it('eases in, holds and releases, ending at rest', () => {
    const player = new ReactionPlayer();
    player.play(get('pleased'), 1, new Rng(2));
    const trace: number[] = [];
    for (let i = 0; i < 240; i++) trace.push(player.update(1 / 60).morphs.get(30) ?? 0);
    expect(Math.max(...trace)).toBeCloseTo(1, 2);
    expect(trace[1]).toBeLessThan(0.3);
    expect(trace.at(-1)).toBe(0);
    expect(player.active).toBeNull();
    // No jumps bigger than an ease would make.
    for (let i = 1; i < trace.length; i++) expect(Math.abs((trace[i] ?? 0) - (trace[i - 1] ?? 0))).toBeLessThan(0.25);
  });

  it('tilts the head toward the tapped side when pleased', () => {
    const left = new ReactionPlayer();
    left.play(get('pleased'), 1, new Rng(2));
    const right = new ReactionPlayer();
    right.play(get('pleased'), -1, new Rng(2));
    for (let i = 0; i < 30; i++) {
      left.update(1 / 60);
      right.update(1 / 60);
    }
    expect(left.output.headRoll).toBeGreaterThan(0);
    expect(right.output.headRoll).toBeCloseTo(-left.output.headRoll, 6);
  });

  it('moves surprise into a smile in the second beat', () => {
    const player = new ReactionPlayer();
    player.play(get('surprised'), 0, new Rng(4));
    let earlyBrow = 0;
    let lateSmile = 0;
    for (let i = 0; i < 20; i++) earlyBrow = Math.max(earlyBrow, player.update(1 / 60).morphs.get(21) ?? 0);
    expect(player.output.morphs.get(15) ?? 0).toBeLessThan(0.05);
    for (let i = 0; i < 60; i++) lateSmile = Math.max(lateSmile, player.update(1 / 60).morphs.get(15) ?? 0);
    expect(earlyBrow).toBeGreaterThan(0.8);
    expect(lateSmile).toBeGreaterThan(0.4);
  });

  it('cross-fades when interrupted, without a jump', () => {
    const player = new ReactionPlayer();
    player.play(get('pout'), 0, new Rng(1));
    for (let i = 0; i < 40; i++) player.update(1 / 60);
    const before = player.output.morphs.get(12) ?? 0;
    player.play(get('pleased'), 0, new Rng(1));
    const after = player.update(1 / 60).morphs.get(12) ?? 0;
    expect(before).toBeGreaterThan(0.4);
    expect(after).toBeGreaterThan(before * 0.8);
    for (let i = 0; i < 20; i++) player.update(1 / 60);
    expect(player.output.morphs.get(12) ?? 0).toBe(0);
    expect(player.active).toBe('pleased');
  });

  it('nods down and back up, and reports lid closure for the blink rule', () => {
    const player = new ReactionPlayer();
    player.play(get('flustered'), 0, new Rng(6));
    let lowest = 0;
    let lids = 0;
    for (let i = 0; i < 120; i++) {
      const o = player.update(1 / 60);
      lowest = Math.min(lowest, o.headPitch);
      lids = Math.max(lids, o.lids);
    }
    expect(lowest).toBeLessThan((-5 * Math.PI) / 180);
    expect(lids).toBeGreaterThan(0.9);
  });
});

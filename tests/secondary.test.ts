import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { findSecondaryChains, SpringChains, type ChainBone, type ChainRig } from '../src/life/secondary';

const bone = (name: string, parentIndex: number, extra: Partial<ChainBone> = {}): ChainBone => ({ name, englishName: '', parentIndex, ...extra });

describe('findSecondaryChains', () => {
  it('finds hair and ribbon chains, root to tip, and skips face bones', () => {
    const bones = [
      bone('センター', -1),
      bone('頭', 0),
      bone('Jnt_RSD_PC0007H000Hair_BS', 1),
      bone('Jnt_RSD_PC0007H000Hair_00', 2),
      bone('Jnt_RSD_PC0007H000Hair_01', 3),
      bone('左眉毛', 1),
      bone('左眉毛2', 5),
      bone('Jnt_L_NeckRibbon_00', 0),
      bone('Jnt_L_NeckRibbon_01', 7),
      bone('前髪', 1),
      bone('detail_bone', 1),
      bone('detail_bone2', 10),
    ];
    expect(findSecondaryChains(bones)).toEqual([
      [2, 3, 4],
      [7, 8],
    ]);
  });

  it('splits at branches and leaves IK, append and excluded bones alone', () => {
    const bones = [
      bone('頭', -1),
      bone('髪1', 0),
      bone('髪2a', 1),
      bone('髪3a', 2),
      bone('髪2b', 1),
      bone('髪3b', 4),
      bone('スカート1', 0, { appendTransform: { parentIndex: 0, weight: 1 } }),
      bone('スカート2', 6),
      bone('skirt_a', 0),
      bone('skirt_b', 8),
      bone('tail_1', 0, { ik: { targetIndex: 11, links: [] } }),
      bone('tail_2', 10),
    ];
    const chains = findSecondaryChains(bones, new Set([8]));
    expect(chains).toContainEqual([2, 3]);
    expect(chains).toContainEqual([4, 5]);
    expect(chains.flat()).not.toContain(6);
    expect(chains.flat()).not.toContain(8);
    expect(chains.flat()).not.toContain(10);
    expect(chains.flat()).not.toContain(11);
  });
});

/** A head with a three-bone strand hanging below it. */
class FakeRig implements ChainRig {
  readonly rest = [new Vector3(0, 10, 0), new Vector3(0.5, 10, 0), new Vector3(0.5, 9, 0), new Vector3(0.5, 8, 0)];
  readonly parents = [-1, 0, 1, 2];
  readonly local = this.rest.map(() => new Quaternion());
  head = new Quaternion();

  begin(): void {
    for (const q of this.local) q.identity();
    this.local[0]?.copy(this.head);
  }
  restPosition(index: number, out: Vector3): Vector3 {
    return out.copy(this.rest[index] ?? new Vector3());
  }
  localRotation(index: number, out: Quaternion): Quaternion {
    return out.copy(this.local[index] ?? new Quaternion());
  }
  worldTransform(index: number): { position: Vector3; rotation: Quaternion } {
    if (index !== 0) throw new Error('only the head is an ancestor here');
    return { position: this.rest[0]?.clone() ?? new Vector3(), rotation: this.head.clone() };
  }
  rotate(index: number, q: Quaternion): void {
    this.local[index]?.multiply(q);
  }
  parentOf(index: number): number {
    return this.parents[index] ?? -1;
  }
  /** Angle of strand bone `index` from its animated (head-following) orientation. */
  lag(index: number): number {
    return (this.local[index] ?? new Quaternion()).angleTo(new Quaternion());
  }
}

function simulate(hz: number, seconds: number, headAt: (t: number) => number, record?: (rig: FakeRig, t: number) => void): FakeRig {
  const rig = new FakeRig();
  const springs = new SpringChains(rig, [[1, 2, 3]], 12);
  for (let t = 0; t < seconds; t += 1 / hz) {
    rig.head.setFromAxisAngle(new Vector3(0, 1, 0), headAt(t));
    rig.begin();
    springs.update(1 / hz);
    record?.(rig, t);
  }
  return rig;
}

describe('SpringChains', () => {
  it('lags behind a head turn, stays within 25°, then settles back', () => {
    let peak = 0;
    const turn = (t: number): number => (t < 0.5 ? 0 : t < 0.7 ? ((t - 0.5) / 0.2) * 1.2 : 1.2);
    const rig = simulate(60, 4, turn, (r, t) => {
      if (t > 0.5 && t < 1.2) peak = Math.max(peak, r.lag(1), r.lag(2));
    });
    expect(peak).toBeGreaterThan((3 * Math.PI) / 180);
    expect(peak).toBeLessThanOrEqual((25 * Math.PI) / 180 + 1e-3);
    // Settled: only the small gravity sag remains (the strand already hangs, so none).
    expect(rig.lag(1)).toBeLessThan((1 * Math.PI) / 180);
    expect(rig.lag(2)).toBeLessThan((1 * Math.PI) / 180);
  });

  it('behaves the same at 30 and 120 Hz', () => {
    const turn = (t: number): number => Math.sin(t * 3) * 0.6;
    const a = simulate(30, 2, turn).lag(2);
    const b = simulate(120, 2, turn).lag(2);
    expect(Math.abs(a - b)).toBeLessThan((2 * Math.PI) / 180);
  });

  it('survives a long stall without exploding', () => {
    const rig = new FakeRig();
    const springs = new SpringChains(rig, [[1, 2, 3]], 12);
    rig.begin();
    springs.update(1 / 60);
    rig.head.setFromAxisAngle(new Vector3(0, 1, 0), 1);
    rig.begin();
    springs.update(5);
    for (const q of rig.local) expect(Number.isFinite(q.w)).toBe(true);
    expect(rig.lag(2)).toBeLessThan(1e-6);
  });

  it('does nothing when disabled', () => {
    const rig = new FakeRig();
    const springs = new SpringChains(rig, [[1, 2, 3]], 12);
    springs.enabled = false;
    rig.head.setFromAxisAngle(new Vector3(0, 1, 0), 1);
    rig.begin();
    springs.update(1 / 60);
    expect(rig.lag(1)).toBe(0);
  });
});

describe('SpringChains gravity', () => {
  it('keeps a strand hanging when the head tips, but leaves turns and the rest pose alone', () => {
    const tip = (axis: Vector3) => {
      const rig = new FakeRig();
      const springs = new SpringChains(rig, [[1, 2, 3]], 12);
      for (let i = 0; i < 240; i++) {
        rig.head.setFromAxisAngle(axis, 0.4);
        rig.begin();
        springs.update(1 / 60);
      }
      // World direction of the first strand segment versus where the head put it.
      const animated = new Vector3(0, -1, 0).applyQuaternion(rig.head);
      const actual = new Vector3(0, -1, 0).applyQuaternion(rig.local[1] ?? new Quaternion()).applyQuaternion(rig.head);
      return { lag: rig.lag(1), hangsLower: actual.y < animated.y - 1e-4 };
    };
    const tipped = tip(new Vector3(1, 0, 0));
    expect(tipped.lag).toBeGreaterThan((4 * Math.PI) / 180);
    expect(tipped.hangsLower).toBe(true);
    expect(tip(new Vector3(0, 1, 0)).lag).toBeLessThan(1e-3);
  });
});

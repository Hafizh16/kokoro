import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { mapBones, type NamedBone } from '../src/rig/nameMap';
import { angleBelowHorizontal, computeRelaxedStance, type StanceBone } from '../src/rig/stance';

type Spec = readonly [name: string, parent: string | null, pos: readonly [number, number, number]];

function rig(spec: readonly Spec[]): { bones: (StanceBone & NamedBone)[] } {
  const names = spec.map(([n]) => n);
  return {
    bones: spec.map(([name, parent, position]) => ({
      name,
      englishName: '',
      parentIndex: parent === null ? -1 : names.indexOf(parent),
      position,
    })),
  };
}

/** A T-pose left arm in MMD space (+X outward, model faces −Z, palms down). */
function tPose(armY = 15, dropDeg = 0): readonly Spec[] {
  const r = (len: number): [number, number, number] => {
    const a = (dropDeg * Math.PI) / 180;
    return [len * Math.cos(a), armY - len * Math.sin(a), 0];
  };
  return [
    ['上半身', null, [0, 11, 0]],
    ['左肩', '上半身', [0.8, armY, 0]],
    ['左腕', '左肩', [1.5, armY, 0]],
    ['左ひじ', '左腕', ((): [number, number, number] => { const p = r(3.5); return [1.5 + p[0], p[1], 0]; })()],
    ['左手首', '左ひじ', ((): [number, number, number] => { const p = r(6.5); return [1.5 + p[0], p[1], 0]; })()],
    ['左親指１', '左手首', [8.2, armY, -0.4]],
    ['左親指２', '左親指１', [8.6, armY, -0.6]],
    ['左人指１', '左手首', [8.8, armY, -0.3]],
    ['左人指２', '左人指１', [9.3, armY, -0.3]],
    ['左中指１', '左手首', [8.9, armY, 0]],
    ['左中指２', '左中指１', [9.4, armY, 0]],
    ['左小指１', '左手首', [8.7, armY, 0.35]],
    ['左小指２', '左小指１', [9.1, armY, 0.35]],
  ];
}

/** World rotation of a bone: product of local rotations along its ancestry. */
function worldRotation(bones: readonly NamedBone[], local: Map<number, Quaternion>, index: number): Quaternion {
  const chain: number[] = [];
  for (let i = index; i >= 0; i = bones[i]!.parentIndex) chain.unshift(i);
  const q = new Quaternion();
  for (const i of chain) q.multiply(local.get(i) ?? new Quaternion());
  return q;
}

function boneDir(bones: readonly (StanceBone & NamedBone)[], local: Map<number, Quaternion>, from: number, to: number): Vector3 {
  const rest = new Vector3(...bones[to]!.position).sub(new Vector3(...bones[from]!.position)).normalize();
  return rest.applyQuaternion(worldRotation(bones, local, from));
}

describe('computeRelaxedStance', () => {
  it('lowers a T-posed upper arm to about 71° below horizontal (72° drop, tilted forward)', () => {
    const { bones } = rig(tPose());
    const stance = computeRelaxedStance(bones, mapBones(bones));
    const upper = boneDir(bones, stance, 2, 3);
    expect(angleBelowHorizontal(upper)).toBeCloseTo(70.8, 0);
    expect(upper.x).toBeGreaterThan(0); // still on the outside of the body
    expect(upper.z).toBeLessThan(0); // forward is −Z in MMD space
  });

  it('bends the elbow toward the front, not backwards', () => {
    const { bones } = rig(tPose());
    const stance = computeRelaxedStance(bones, mapBones(bones));
    const upper = boneDir(bones, stance, 2, 3);
    const fore = boneDir(bones, stance, 3, 4);
    expect(fore.z).toBeLessThan(upper.z - 0.1);
    expect(fore.angleTo(upper) * (180 / Math.PI)).toBeCloseTo(12, 0);
  });

  it('curls fingers toward the palm (downward at rest, inward once lowered)', () => {
    const { bones } = rig(tPose());
    const stance = computeRelaxedStance(bones, mapBones(bones));
    const restDir = new Vector3(0.5, 0, 0).normalize();
    const curled = restDir.clone().applyQuaternion(stance.get(9)!); // middle finger root, local
    expect(curled.y).toBeLessThan(0);
    // Index curls less than the little finger.
    const angle = (i: number) => 2 * Math.acos(Math.min(1, Math.abs(stance.get(i)!.w)));
    expect(angle(7)).toBeLessThan(angle(11));
  });

  it('applies a gentler correction to A-pose models and leaves already-lowered arms alone', () => {
    const aPose = rig(tPose(15, 40)).bones;
    const aStance = computeRelaxedStance(aPose, mapBones(aPose));
    expect(angleBelowHorizontal(boneDir(aPose, aStance, 2, 3))).toBeCloseTo(70.8, 0);
    const aRotation = 2 * Math.acos(aStance.get(2)!.w) * (180 / Math.PI);
    expect(aRotation).toBeLessThan(40);

    const down = rig(tPose(15, 75)).bones;
    expect(computeRelaxedStance(down, mapBones(down)).has(2)).toBe(false);
  });

  it('does nothing when arm bones are missing', () => {
    const { bones } = rig([['上半身', null, [0, 11, 0]], ['首', '上半身', [0, 15, 0]]]);
    expect(computeRelaxedStance(bones, mapBones(bones)).size).toBe(0);
  });
});

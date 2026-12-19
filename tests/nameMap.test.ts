import { describe, expect, it } from 'vitest';
import { mapBones, mapMorphs, normalizeName, type NamedBone } from '../src/rig/nameMap';

function skeleton(spec: readonly (readonly [string, string | null, string?])[]): NamedBone[] {
  const names = spec.map(([n]) => n);
  return spec.map(([name, parent, english]) => ({
    name,
    englishName: english ?? '',
    parentIndex: parent === null ? -1 : names.indexOf(parent),
  }));
}

// Mirrors quirks of real models: full-width ＩＫ, an extra 上半身1 spine bone,
// game-style helper joints and full-width finger digits.
const JP_RIG = skeleton([
  ['全ての親', null],
  ['センター', '全ての親'],
  ['グルーブ', 'センター'],
  ['下半身', 'グルーブ'],
  ['上半身', 'グルーブ'],
  ['上半身1', '上半身'],
  ['上半身2', '上半身1'],
  ['首', '上半身2'],
  ['頭', '首'],
  ['両目', '頭'],
  ['左目', '頭'],
  ['右目', '頭'],
  ['Jnt_C_EyeRoot_00', '頭'],
  ['左肩', '上半身2'],
  ['左腕', '左肩'],
  ['左ひじ', '左腕'],
  ['左手首', '左ひじ'],
  ['左親指１', '左手首'],
  ['左親指２', '左親指１'],
  ['左人指１', '左手首'],
  ['左人指２', '左人指１'],
  ['左人指３', '左人指２'],
  ['左小指１', '左手首'],
  ['左足', '下半身'],
  ['左足ＩＫ', '全ての親'],
]);

describe('normalizeName', () => {
  it('folds full-width, half-width and case differences', () => {
    expect(normalizeName('左足ＩＫ')).toBe('左足ik');
    expect(normalizeName('ｳｨﾝｸ２右')).toBe('ウィンク2右');
    expect(normalizeName('  Upper   Body ')).toBe('upper body');
  });
});

describe('mapBones', () => {
  const map = mapBones(JP_RIG);

  it('finds standard Japanese bones, including full-width IK names', () => {
    expect(map.indices.head).toBe(8);
    expect(map.indices.neck).toBe(7);
    expect(map.indices.upperBody).toBe(4);
    expect(map.indices.upperBody2).toBe(6);
    expect(map.indices.eyes).toBe(9);
    expect(map.indices.legIkL).toBe(24);
    expect(map.sources.head).toBe('name');
  });

  it('collects the spine chain between the upper body and the neck', () => {
    expect(map.spine).toEqual([4, 5, 6]);
  });

  it('collects finger chains in order', () => {
    expect(map.fingers.L).toEqual([[17, 18], [19, 20, 21], [], [], [22]]);
    expect(map.fingers.R).toEqual([[], [], [], [], []]);
  });

  it('reports missing channels instead of guessing', () => {
    expect(map.indices.armR).toBeUndefined();
    expect(map.indices.toeIkL).toBeUndefined();
  });

  it('falls back to the English name field', () => {
    const english = mapBones(skeleton([['Bone_000', null, 'Upper Body'], ['Bone_001', 'Bone_000', 'Neck'], ['Bone_002', 'Bone_001', 'Head']]));
    expect(english.indices).toMatchObject({ upperBody: 0, neck: 1, head: 2 });
    expect(english.sources.head).toBe('english');
  });

  it('accepts English names in the primary name field', () => {
    const rig = mapBones(skeleton([['upper body', null], ['neck', 'upper body'], ['head', 'neck'], ['arm_L', 'upper body']]));
    expect(rig.indices).toMatchObject({ upperBody: 0, neck: 1, head: 2, armL: 3 });
  });

  it('infers a missing head from the neck’s largest subtree', () => {
    const rig = mapBones(skeleton([['首', null], ['ribbon', '首'], ['skull', '首'], ['hair', 'skull'], ['ahoge', 'skull']]));
    expect(rig.indices.head).toBe(2);
    expect(rig.sources.head).toBe('structure');
  });

  it('infers a missing neck from the head’s parent', () => {
    const rig = mapBones(skeleton([['spine', null], ['頭', 'spine']]));
    expect(rig.indices.neck).toBe(0);
    expect(rig.sources.neck).toBe('structure');
  });
});

describe('mapMorphs', () => {
  const morphs = ['あ', 'い', 'う', 'え', 'お', 'ん', 'ω', '∧', '真面目', '困る', 'にこり', '怒り', '上', '上左', '下', 'まばたき', 'ウィンク２', 'ｳｨﾝｸ２右', '笑い', 'ウィンク', 'ウィンク右']
    .map((name) => ({ name, englishName: '' }));
  const map = mapMorphs(morphs);

  it('maps vowels, blinks and brows by standard names', () => {
    expect(map.indices).toMatchObject({ a: 0, i: 1, u: 2, e: 3, o: 4, n: 5, mouthOmega: 6, mouthFrown: 7 });
    expect(map.indices).toMatchObject({ browSerious: 8, browTroubled: 9, browSmile: 10, browAngry: 11, browUp: 12, browDown: 14 });
    expect(map.indices).toMatchObject({ blink: 15, blinkL: 16, blinkR: 17, smileEyes: 18, winkL: 19, winkR: 20 });
  });

  it('matches whole names only (上 must not match 上左)', () => {
    expect(map.indices.browUp).toBe(12);
  });

  it('leaves absent expressions unmapped so behaviours can degrade', () => {
    expect(map.indices.blush).toBeUndefined();
    expect(map.indices.surprisedEyes).toBeUndefined();
  });

  it('uses the English name field when Japanese names are absent', () => {
    const english = mapMorphs([
      { name: 'Morph_01', englishName: 'Blink' },
      { name: 'Morph_02', englishName: 'A' },
      { name: 'Morph_03', englishName: 'Smile' },
    ]);
    expect(english.indices).toMatchObject({ blink: 0, a: 1, smileEyes: 2 });
    expect(english.sources.blink).toBe('english');
  });
});

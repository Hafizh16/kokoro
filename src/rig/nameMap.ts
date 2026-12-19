/**
 * Finds standard MMD bones and morphs by name, tolerating the variations real models
 * ship with: full-width/half-width forms (`左足ＩＫ`, `ｳｨﾝｸ２右`), English-only rigs,
 * romanised names and missing bones. Everything downstream asks for a semantic
 * channel ("head", "blink") and degrades gracefully when it is absent.
 */

export interface NamedBone {
  readonly name: string;
  readonly englishName: string;
  readonly parentIndex: number;
}

export interface NamedMorph {
  readonly name: string;
  readonly englishName: string;
}

/** NFKC, trimmed, lower-case, single spaces: the form all comparisons use. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

type Aliases = { readonly jp: readonly string[]; readonly en: readonly string[] };
const a = (jp: readonly string[], en: readonly string[] = []): Aliases => ({ jp, en });

export const BONE_ALIASES = {
  center: a(['センター'], ['center', 'centre']),
  groove: a(['グルーブ'], ['groove']),
  waist: a(['腰'], ['waist']),
  lowerBody: a(['下半身'], ['lower body', 'lowerbody', 'lower_body']),
  upperBody: a(['上半身'], ['upper body', 'upperbody', 'upper_body', 'spine']),
  upperBody2: a(['上半身2'], ['upper body2', 'upper body 2', 'upperbody2', 'upper_body2', 'chest']),
  neck: a(['首'], ['neck']),
  head: a(['頭'], ['head']),
  eyes: a(['両目'], ['eyes', 'both eyes']),
  eyeL: a(['左目'], ['eye_l', 'left eye', 'eye l', 'l eye', 'eye.l']),
  eyeR: a(['右目'], ['eye_r', 'right eye', 'eye r', 'r eye', 'eye.r']),
  shoulderL: a(['左肩'], ['shoulder_l', 'left shoulder', 'shoulder l', 'shoulder.l']),
  shoulderR: a(['右肩'], ['shoulder_r', 'right shoulder', 'shoulder r', 'shoulder.r']),
  armL: a(['左腕'], ['arm_l', 'left arm', 'arm l', 'upper arm_l', 'upperarm.l']),
  armR: a(['右腕'], ['arm_r', 'right arm', 'arm r', 'upper arm_r', 'upperarm.r']),
  elbowL: a(['左ひじ', '左肘', '左ヒジ'], ['elbow_l', 'left elbow', 'elbow l', 'forearm.l']),
  elbowR: a(['右ひじ', '右肘', '右ヒジ'], ['elbow_r', 'right elbow', 'elbow r', 'forearm.r']),
  wristL: a(['左手首'], ['wrist_l', 'left wrist', 'wrist l', 'hand_l', 'hand.l']),
  wristR: a(['右手首'], ['wrist_r', 'right wrist', 'wrist r', 'hand_r', 'hand.r']),
  legL: a(['左足'], ['leg_l', 'left leg', 'leg l', 'thigh.l']),
  legR: a(['右足'], ['leg_r', 'right leg', 'leg r', 'thigh.r']),
  kneeL: a(['左ひざ', '左膝', '左ヒザ'], ['knee_l', 'left knee', 'knee l', 'shin.l']),
  kneeR: a(['右ひざ', '右膝', '右ヒザ'], ['knee_r', 'right knee', 'knee r', 'shin.r']),
  ankleL: a(['左足首'], ['ankle_l', 'left ankle', 'ankle l', 'foot.l']),
  ankleR: a(['右足首'], ['ankle_r', 'right ankle', 'ankle r', 'foot.r']),
  legIkL: a(['左足IK'], ['leg ik_l', 'leg_ik_l', 'left leg ik', 'leg ik l']),
  legIkR: a(['右足IK'], ['leg ik_r', 'leg_ik_r', 'right leg ik', 'leg ik r']),
  toeIkL: a(['左つま先IK'], ['toe ik_l', 'toe_ik_l', 'left toe ik']),
  toeIkR: a(['右つま先IK'], ['toe ik_r', 'toe_ik_r', 'right toe ik']),
} as const satisfies Record<string, Aliases>;

export type BoneChannel = keyof typeof BONE_ALIASES;

export const MORPH_ALIASES = {
  blink: a(['まばたき', '瞬き', 'まばたき2'], ['blink', 'eyes blink', 'blink both']),
  blinkL: a(['ウィンク2', 'まばたき左'], ['blink_l', 'blink left', 'eyes blink left']),
  blinkR: a(['ウィンク2右', 'まばたき右'], ['blink_r', 'blink right', 'eyes blink right']),
  winkL: a(['ウィンク'], ['wink_l', 'wink left', 'eyes wink left']),
  winkR: a(['ウィンク右'], ['wink_r', 'wink right', 'eyes wink right']),
  smileEyes: a(['笑い', 'わらい', '笑顔'], ['smile', 'eye smile', 'happy eyes']),
  surprisedEyes: a(['びっくり', '驚き', '見開き'], ['surprised', 'surprise', 'eyes wide']),
  halfEyes: a(['じと目', 'ジト目'], ['half-lidded', 'jito']),
  a: a(['あ'], ['a', 'ah', 'mouth a']),
  i: a(['い'], ['i', 'mouth i']),
  u: a(['う'], ['u', 'mouth u']),
  e: a(['え'], ['e', 'mouth e']),
  o: a(['お'], ['o', 'mouth o']),
  n: a(['ん'], ['n', 'mouth n']),
  mouthSmile: a(['にやり', 'にっこり', '口角上げ', 'にやり2'], ['mouth smile', 'grin']),
  mouthOmega: a(['ω', 'ω□'], ['omega', 'cat mouth']),
  mouthFrown: a(['∧', '口角下げ'], ['frown', 'mouth down']),
  browUp: a(['上'], ['brows up', 'brow up', 'eyebrows up']),
  browDown: a(['下'], ['brows down', 'brow down', 'eyebrows down']),
  browTroubled: a(['困る'], ['troubled', 'trouble', 'worried']),
  browSerious: a(['真面目'], ['serious']),
  browSmile: a(['にこり'], ['smily', 'smiley', 'cheerful']),
  browAngry: a(['怒り'], ['angry', 'anger']),
  blush: a(['照れ', '赤面', '頬染め'], ['blush', 'shy']),
  tears: a(['涙'], ['tears']),
  tongue: a(['ぺろっ'], ['tongue']),
} as const satisfies Record<string, Aliases>;

export type MorphChannel = keyof typeof MORPH_ALIASES;

export type MatchSource = 'name' | 'english' | 'structure';

export interface ChannelMap<C extends string> {
  readonly indices: Partial<Record<C, number>>;
  readonly sources: Partial<Record<C, MatchSource>>;
}

function lookupTables(items: readonly { name: string; englishName: string }[]) {
  const byName = new Map<string, number>();
  const byEnglish = new Map<string, number>();
  items.forEach((item, i) => {
    const n = normalizeName(item.name);
    if (n !== '' && !byName.has(n)) byName.set(n, i);
    const e = normalizeName(item.englishName);
    if (e !== '' && !byEnglish.has(e)) byEnglish.set(e, i);
  });
  return { byName, byEnglish };
}

function mapChannels<C extends string>(
  items: readonly { name: string; englishName: string }[],
  aliases: Record<C, Aliases>,
): { indices: Partial<Record<C, number>>; sources: Partial<Record<C, MatchSource>> } {
  const { byName, byEnglish } = lookupTables(items);
  const indices: Partial<Record<C, number>> = {};
  const sources: Partial<Record<C, MatchSource>> = {};
  for (const channel of Object.keys(aliases) as C[]) {
    const { jp, en } = aliases[channel];
    let found: number | undefined;
    let source: MatchSource = 'name';
    // Japanese standard names first; a few English rigs use them in the name field.
    for (const alias of [...jp, ...en]) {
      found = byName.get(normalizeName(alias));
      if (found !== undefined) break;
    }
    if (found === undefined) {
      source = 'english';
      for (const alias of [...jp, ...en]) {
        found = byEnglish.get(normalizeName(alias));
        if (found !== undefined) break;
      }
    }
    if (found !== undefined) {
      indices[channel] = found;
      sources[channel] = source;
    }
  }
  return { indices, sources };
}

export interface BoneMap extends ChannelMap<BoneChannel> {
  /**
   * Finger chains per side in fixed slots (0 thumb, 1 index, 2 middle, 3 ring,
   * 4 little), each ordered root → tip; a missing finger is an empty array.
   */
  readonly fingers: { readonly L: readonly (readonly number[])[]; readonly R: readonly (readonly number[])[] };
  /** Spine bones from the upper body up to (not including) the neck. */
  readonly spine: readonly number[];
}

const FINGER_NAMES = ['親指', '人指', '中指', '薬指', '小指'] as const;
const FINGER_PATTERN = /^(左|右)(親指|人指|中指|薬指|小指)([0-3])$/;

function findFingers(bones: readonly NamedBone[]): BoneMap['fingers'] {
  const chains = { L: FINGER_NAMES.map(() => [] as [number, number][]), R: FINGER_NAMES.map(() => [] as [number, number][]) };
  bones.forEach((bone, index) => {
    const m = FINGER_PATTERN.exec(normalizeName(bone.name));
    if (!m) return;
    const side = m[1] === '左' ? 'L' : 'R';
    const finger = FINGER_NAMES.indexOf(m[2] as (typeof FINGER_NAMES)[number]);
    chains[side][finger]?.push([Number(m[3]), index]);
  });
  const order = (list: [number, number][][]) => list.map((c) => c.sort((x, y) => x[0] - y[0]).map(([, i]) => i));
  return { L: order(chains.L), R: order(chains.R) };
}

function descendantCounts(bones: readonly NamedBone[]): number[] {
  const counts = new Array<number>(bones.length).fill(0);
  bones.forEach((_, i) => {
    let p = bones[i]?.parentIndex ?? -1;
    let guard = 0;
    while (p >= 0 && p < bones.length && guard++ < bones.length) {
      counts[p] = (counts[p] ?? 0) + 1;
      p = bones[p]?.parentIndex ?? -1;
    }
  });
  return counts;
}

export function mapBones(bones: readonly NamedBone[]): BoneMap {
  const { indices, sources } = mapChannels(bones, BONE_ALIASES);

  // Structural fallbacks for the two bones look-at and framing depend on most.
  if (indices.head === undefined && indices.neck !== undefined) {
    const counts = descendantCounts(bones);
    let best = -1;
    bones.forEach((bone, i) => {
      if (bone.parentIndex === indices.neck && (best < 0 || (counts[i] ?? 0) > (counts[best] ?? 0))) best = i;
    });
    if (best >= 0) {
      indices.head = best;
      sources.head = 'structure';
    }
  }
  if (indices.neck === undefined && indices.head !== undefined) {
    const parent = bones[indices.head]?.parentIndex ?? -1;
    if (parent >= 0) {
      indices.neck = parent;
      sources.neck = 'structure';
    }
  }

  const spine: number[] = [];
  if (indices.neck !== undefined && indices.upperBody !== undefined) {
    let p = bones[indices.neck]?.parentIndex ?? -1;
    let guard = 0;
    while (p >= 0 && guard++ < bones.length) {
      spine.unshift(p);
      if (p === indices.upperBody) break;
      p = bones[p]?.parentIndex ?? -1;
    }
    if (spine[0] !== indices.upperBody) spine.length = 0;
  }

  return { indices, sources, fingers: findFingers(bones), spine };
}

export type MorphMap = ChannelMap<MorphChannel>;

export function mapMorphs(morphs: readonly NamedMorph[]): MorphMap {
  return mapChannels(morphs, MORPH_ALIASES);
}

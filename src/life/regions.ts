/** Coarse tap regions (DESIGN §7.8). Deliberately coarse, so every response stays tasteful. */
export type Region = 'head' | 'face' | 'hand' | 'body';

export interface RegionRig {
  readonly parents: readonly number[];
  readonly head: number | undefined;
  readonly wrists: readonly number[];
  /** Hair and ribbon bones: always "head" when under the head. */
  readonly hair: ReadonlySet<number>;
}

export interface HitFacts {
  /** Bone with the most skin weight over the hit triangle's three vertices. */
  readonly bone: number;
  /** Hit-surface normal · the head's forward direction (world space). */
  readonly facing: number;
  /** The hit is above her brow line. */
  readonly aboveBrows: boolean;
  /** The hit is in front of her face: between chin and brows, within the face's width. */
  readonly inFace: boolean;
}

function isUnder(parents: readonly number[], bone: number, ancestor: number | undefined): boolean {
  if (ancestor === undefined) return false;
  let b = bone;
  for (let guard = 0; b >= 0 && guard <= parents.length; guard++) {
    if (b === ancestor) return true;
    b = parents[b] ?? -1;
  }
  return false;
}

/**
 * Maps a hit to a region through the bone hierarchy (D-015): descendants of 頭 split
 * into face (facing forward, below the brows) and head (top, back, hair, headwear);
 * descendants of 手首 are hands; everything else is body. Hair is head, except a
 * strand hanging in front of the face, where a tap is plainly meant for her face.
 */
export function classifyHit(rig: RegionRig, hit: HitFacts): Region {
  if (isUnder(rig.parents, hit.bone, rig.head)) {
    if (rig.hair.has(hit.bone)) return hit.facing > 0.3 && hit.inFace ? 'face' : 'head';
    return hit.facing > 0.3 && !hit.aboveBrows ? 'face' : 'head';
  }
  if (rig.wrists.some((w) => isUnder(rig.parents, hit.bone, w))) return 'hand';
  return 'body';
}

/** Sums skin weights per bone over a triangle; returns the heaviest bone (−1 if none). */
export function dominantBone(indices: readonly number[], weights: readonly number[]): number {
  const totals = new Map<number, number>();
  for (let i = 0; i < indices.length; i++) {
    const w = weights[i] ?? 0;
    if (w <= 0) continue;
    const b = indices[i] ?? -1;
    totals.set(b, (totals.get(b) ?? 0) + w);
  }
  let best = -1;
  let bestWeight = 0;
  for (const [b, w] of totals) {
    if (w > bestWeight) {
      best = b;
      bestWeight = w;
    }
  }
  return best;
}

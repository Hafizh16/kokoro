import { Quaternion, Vector3, type Bone } from 'three';
import type { ThreeMmdModel } from '@yohawing/three-mmd-loader';
import { mmdToThreeQuaternion, mmdToThreeVector } from './coords';
import { mapBones, mapMorphs, type BoneMap, type MorphMap, type NamedMorph } from './nameMap';
import { computeRelaxedStance } from './stance';

export type MorphKind = 'base' | 'group' | 'vertex' | 'bone' | 'uv' | 'additionalUv' | 'material' | 'flip' | 'impulse' | 'unknown';

export interface MorphInfo extends NamedMorph {
  readonly index: number;
  readonly kind: MorphKind;
}

/** Per-frame pose in MMD space: local rotations, rest-relative translations, morph weights. */
interface PoseBuffers {
  readonly rotations: Float32Array;
  readonly positions: Float32Array;
  readonly scales: Float32Array;
  readonly morphWeights: Float32Array;
  readonly ikEnabled: Uint8Array;
}

interface RigDriver {
  readonly kind: 'host-rig' | 'direct';
  commit(seconds: number, physics: boolean): void;
}

interface HostRigRuntime {
  setHostRig(definition: { drivenBoneIndices: Uint32Array; goalBoneIndices: Uint32Array }, mesh: ThreeMmdModel['mesh']): void;
  setHostPose(pose: PoseBuffers): void;
}

const NO_PHYSICS = { physics: false } as const;

function hasHostRig(runtime: unknown): runtime is HostRigRuntime {
  const r = runtime as Partial<HostRigRuntime> | null;
  return typeof r?.setHostRig === 'function' && typeof r.setHostPose === 'function';
}

/**
 * PMX through the WASM runtime: we hand it the whole local pose every frame, and it
 * applies bone morphs, append (付与) transforms, leg IK and physics after us.
 */
function createHostRigDriver(model: ThreeMmdModel, runtime: HostRigRuntime, pose: PoseBuffers): RigDriver {
  // "Driven" bones are protected from append and IK. We protect none: every bone
  // takes our local pose and still gets its 付与 and leg IK, as under a VMD. The IK
  // controllers (足ＩＫ, つま先ＩＫ) are declared as goals so their rest positions
  // keep the feet planted while the hips move.
  const goals = Uint32Array.from(model.bones.flatMap((b, i) => (b.ik ? [i] : [])));
  runtime.setHostRig({ drivenBoneIndices: new Uint32Array(0), goalBoneIndices: goals }, model.mesh);
  runtime.setHostPose(pose);
  return {
    kind: 'host-rig',
    commit(seconds, physics) {
      model.update(seconds, physics ? undefined : NO_PHYSICS);
    },
  };
}

/**
 * PMD models (and PMX if the WASM core fails) run on the loader's TypeScript runtime,
 * which has no host rig. Morphs go in as overrides; bone rotations are written onto
 * the three.js skeleton after the runtime's update. Leg IK still runs inside the
 * update, on the rest legs, which is all the idle layers need.
 */
function createDirectDriver(model: ThreeMmdModel, pose: PoseBuffers): RigDriver {
  const bones: readonly Bone[] = model.mesh.skeleton.bones;
  const restQ = bones.map((b) => b.quaternion.clone());
  const restP = bones.map((b) => b.position.clone());
  const allMorphs = new Uint32Array(pose.morphWeights.length);
  for (let i = 0; i < allMorphs.length; i++) allMorphs[i] = i;
  const overrides = { indices: allMorphs, weights: pose.morphWeights };
  const q = new Quaternion();
  const p = new Vector3();
  const touched = new Uint8Array(bones.length);

  return {
    kind: 'direct',
    commit(seconds, physics) {
      model.update(seconds, allMorphs.length > 0 ? { morphOverrides: overrides, physics } : { physics });
      for (let i = 0; i < bones.length; i++) {
        const bone = bones[i];
        const rq = restQ[i];
        const rp = restP[i];
        if (!bone || !rq || !rp) continue;
        const r = i * 4;
        const t = i * 3;
        const rotated = pose.rotations[r] !== 0 || pose.rotations[r + 1] !== 0 || pose.rotations[r + 2] !== 0;
        const moved = pose.positions[t] !== 0 || pose.positions[t + 1] !== 0 || pose.positions[t + 2] !== 0;
        if (!rotated && !moved && touched[i] === 0) continue;
        q.set(pose.rotations[r] ?? 0, pose.rotations[r + 1] ?? 0, pose.rotations[r + 2] ?? 0, pose.rotations[r + 3] ?? 1);
        bone.quaternion.copy(rq).multiply(mmdToThreeQuaternion(q));
        p.set(pose.positions[t] ?? 0, pose.positions[t + 1] ?? 0, pose.positions[t + 2] ?? 0);
        bone.position.copy(rp).add(mmdToThreeVector(p));
        touched[i] = rotated || moved ? 1 : 0;
      }
    },
  };
}

function readMorphs(model: ThreeMmdModel): MorphInfo[] {
  const raw: unknown = model.mesh.userData.mmdMorphs;
  if (Array.isArray(raw)) {
    return raw.map((m: unknown, index) => {
      const morph = (m ?? {}) as { name?: unknown; englishName?: unknown; type?: unknown };
      return {
        index,
        name: typeof morph.name === 'string' ? morph.name : `#${index}`,
        englishName: typeof morph.englishName === 'string' ? morph.englishName : '',
        kind: typeof morph.type === 'string' ? (morph.type as MorphKind) : 'unknown',
      };
    });
  }
  const dict = model.mesh.morphTargetDictionary ?? {};
  return Object.entries(dict)
    .map(([name, index]): MorphInfo => ({ index, name, englishName: '', kind: 'vertex' }))
    .sort((x, y) => x.index - y.index);
}

/**
 * Our adapter over the loader runtime (DESIGN §4.2). Life layers write into one
 * MMD-space pose per frame; the rig hands it to whichever runtime the model got.
 */
export class CharacterRig {
  readonly boneMap: BoneMap;
  readonly morphMap: MorphMap;
  readonly morphs: readonly MorphInfo[];
  readonly driverKind: RigDriver['kind'];
  readonly stanceBones: number;
  /** Bullet physics (when the model has it) runs while this is on. */
  physicsEnabled = true;

  private readonly pose: PoseBuffers;
  private readonly stance: Map<number, Quaternion>;
  private readonly driver: RigDriver;
  private readonly scratch = new Quaternion();
  private readonly scratch2 = new Quaternion();
  private readonly fkCache = new Map<number, { position: Vector3; rotation: Quaternion }>();
  private readonly rest: readonly (readonly [number, number, number])[];
  private readonly parents: readonly number[];

  constructor(readonly model: ThreeMmdModel) {
    const boneCount = model.bones.length;
    this.morphs = readMorphs(model);
    this.boneMap = mapBones(model.bones);
    this.morphMap = mapMorphs(this.morphs);
    const ikChains = model.bones.filter((b) => b.ik !== undefined).length;
    this.pose = {
      rotations: new Float32Array(boneCount * 4),
      positions: new Float32Array(boneCount * 3),
      scales: new Float32Array(boneCount * 3).fill(1),
      morphWeights: new Float32Array(Math.max(this.morphs.length, model.metadata.counts.morphs)),
      ikEnabled: new Uint8Array(ikChains).fill(1),
    };
    this.rest = model.bones.map((b) => b.position);
    this.parents = model.bones.map((b) => b.parentIndex);
    this.stance = computeRelaxedStance(model.bones, this.boneMap);
    this.stanceBones = this.stance.size;
    this.beginFrame();

    const runtime: unknown = model.runtime;
    this.driver = hasHostRig(runtime) ? createHostRigDriver(model, runtime, this.pose) : createDirectDriver(model, this.pose);
    this.driverKind = this.driver.kind;
  }

  /** Clears the pose back to the relaxed stance and zero morphs. */
  beginFrame(): void {
    const { rotations, positions, morphWeights } = this.pose;
    rotations.fill(0);
    for (let i = 3; i < rotations.length; i += 4) rotations[i] = 1;
    positions.fill(0);
    morphWeights.fill(0);
    for (const [index, q] of this.stance) rotations.set([q.x, q.y, q.z, q.w], index * 4);
    this.fkCache.clear();
  }

  get boneCount(): number {
    return this.parents.length;
  }

  parentOf(index: number): number {
    return this.parents[index] ?? -1;
  }

  restPosition(index: number, out: Vector3): Vector3 {
    const p = this.rest[index];
    return p ? out.set(p[0], p[1], p[2]) : out.set(0, 0, 0);
  }

  /** The bone's current local rotation in the pose (MMD space). */
  localRotation(index: number, out: Quaternion): Quaternion {
    const r = this.pose.rotations;
    const o = index * 4;
    return out.set(r[o] ?? 0, r[o + 1] ?? 0, r[o + 2] ?? 0, r[o + 3] ?? 1);
  }

  /**
   * Forward kinematics over the pose as written so far (MMD model space), ignoring
   * append, IK and bone morphs. Good for ancestors of secondary chains (head, chest),
   * which none of those touch. Cached until the next `beginFrame` or pose write.
   */
  worldTransform(index: number): { readonly position: Vector3; readonly rotation: Quaternion } {
    const cached = this.fkCache.get(index);
    if (cached) return cached;
    const parent = this.parents[index] ?? -1;
    const rest = this.rest[index] ?? [0, 0, 0];
    const p = this.pose.positions;
    const local = new Vector3(rest[0] + (p[index * 3] ?? 0), rest[1] + (p[index * 3 + 1] ?? 0), rest[2] + (p[index * 3 + 2] ?? 0));
    const rotation = this.localRotation(index, new Quaternion());
    let result: { position: Vector3; rotation: Quaternion };
    if (parent < 0 || parent === index) {
      result = { position: local, rotation };
    } else {
      const up = this.worldTransform(parent);
      const pr = this.rest[parent] ?? [0, 0, 0];
      local.x -= pr[0];
      local.y -= pr[1];
      local.z -= pr[2];
      result = { position: local.applyQuaternion(up.rotation).add(up.position), rotation: up.rotation.clone().multiply(rotation) };
    }
    this.fkCache.set(index, result);
    return result;
  }

  /** Applies `q` (MMD space) after the bone's current local rotation. */
  rotate(boneIndex: number | undefined, q: Quaternion): void {
    if (boneIndex === undefined || boneIndex < 0 || boneIndex * 4 >= this.pose.rotations.length) return;
    const r = this.pose.rotations;
    const o = boneIndex * 4;
    this.scratch.set(r[o] ?? 0, r[o + 1] ?? 0, r[o + 2] ?? 0, r[o + 3] ?? 1);
    this.scratch2.copy(this.scratch).multiply(q).normalize();
    r[o] = this.scratch2.x;
    r[o + 1] = this.scratch2.y;
    r[o + 2] = this.scratch2.z;
    r[o + 3] = this.scratch2.w;
    this.fkCache.clear();
  }

  /** Adds a rest-relative translation (MMD units, parent space). */
  translate(boneIndex: number | undefined, x: number, y: number, z: number): void {
    if (boneIndex === undefined || boneIndex < 0 || boneIndex * 3 >= this.pose.positions.length) return;
    const p = this.pose.positions;
    const o = boneIndex * 3;
    p[o] = (p[o] ?? 0) + x;
    p[o + 1] = (p[o + 1] ?? 0) + y;
    p[o + 2] = (p[o + 2] ?? 0) + z;
    this.fkCache.clear();
  }

  setMorph(index: number | undefined, weight: number): void {
    if (index === undefined || index < 0 || index >= this.pose.morphWeights.length) return;
    this.pose.morphWeights[index] = Math.min(1, Math.max(0, weight));
  }

  morphWeight(index: number): number {
    return this.pose.morphWeights[index] ?? 0;
  }

  /** Evaluates the pose: bone morphs, append, IK and skinning. */
  commit(seconds: number): void {
    this.driver.commit(seconds, this.physicsEnabled);
  }
}

import { Quaternion, Vector3 } from 'three';
import { normalizeName } from '../rig/nameMap';

/** Bones whose names mark hair, ribbons, skirts, tails or ears (DESIGN §7.10). */
const SECONDARY = /髪|ﾊﾈ|毛|hair|ribbon|リボン|スカート|skirt|(^|[^a-z])tail([^a-z]|$)|(^|[^a-z])ears?([^a-z]|$)|しっぽ|尻尾/;
/** Face bones that happen to match (眉毛 eyebrows, まつ毛 lashes). */
const EXCLUDED = /眉|まつ|睫|brow|lash/;

export interface ChainBone {
  readonly name: string;
  readonly englishName: string;
  readonly parentIndex: number;
  readonly ik?: unknown;
  readonly appendTransform?: unknown;
}

/**
 * Finds hair, ribbon and skirt chains: runs of at least two matching bones, root to
 * tip. A branch ends the chain and starts one per child. IK and append-driven bones
 * are left alone, as are any the caller excludes (bones already under real physics).
 */
export function findSecondaryChains(bones: readonly ChainBone[], exclude: ReadonlySet<number> = new Set()): number[][] {
  const ikLinked = new Set<number>();
  bones.forEach((b, i) => {
    const ik = b.ik as { targetIndex?: number; links?: readonly { boneIndex?: number }[] } | undefined;
    if (!ik) return;
    ikLinked.add(i);
    if (ik.targetIndex !== undefined) ikLinked.add(ik.targetIndex);
    for (const link of ik.links ?? []) if (link.boneIndex !== undefined) ikLinked.add(link.boneIndex);
  });
  const matches = bones.map((b, i) => {
    if (exclude.has(i) || ikLinked.has(i) || b.appendTransform) return false;
    const name = `${normalizeName(b.name)} ${normalizeName(b.englishName)}`;
    return SECONDARY.test(name) && !EXCLUDED.test(name);
  });
  const children = bones.map(() => [] as number[]);
  bones.forEach((b, i) => {
    if (matches[i] && b.parentIndex >= 0 && b.parentIndex < bones.length && b.parentIndex !== i) children[b.parentIndex]?.push(i);
  });

  const chains: number[][] = [];
  const starts: number[] = [];
  bones.forEach((b, i) => {
    if (!matches[i]) return;
    const parent = b.parentIndex;
    const parentMatches = parent >= 0 && matches[parent] === true;
    // A chain starts where the parent is not part of one, or where the parent branches.
    if (!parentMatches || (children[parent]?.length ?? 0) > 1) starts.push(i);
  });
  for (const start of starts) {
    const chain = [start];
    let current = start;
    let guard = 0;
    for (;;) {
      const next = children[current] ?? [];
      if (next.length !== 1 || guard++ > bones.length) break;
      current = next[0] ?? -1;
      if (current < 0) break;
      chain.push(current);
    }
    if (chain.length >= 2) chains.push(chain);
  }
  return chains;
}

/** What the springs need from the rig: rest positions and live forward kinematics, MMD space. */
export interface ChainRig {
  restPosition(index: number, out: Vector3): Vector3;
  localRotation(index: number, out: Quaternion): Quaternion;
  worldTransform(index: number): { readonly position: Vector3; readonly rotation: Quaternion };
  rotate(index: number, q: Quaternion): void;
  parentOf(index: number): number;
}

interface Segment {
  readonly bone: number;
  /** Rest offset to the segment's tip, bone-local. */
  readonly offset: Vector3;
  readonly length: number;
  readonly omega: number;
  readonly tail: Vector3;
  readonly velocity: Vector3;
  readonly previousGoal: Vector3;
}

interface SimChain {
  readonly root: number;
  readonly bones: readonly number[];
  /** Simulated segments, or null for bones too short to matter. */
  readonly segments: readonly (Segment | null)[];
}

export interface SpringTuning {
  /** Root segment frequency, Hz; each segment further down is softer. */
  readonly frequency: number;
  readonly falloff: number;
  readonly zeta: number;
  /** How much a strand keeps its rest slope when the head tips, 0…1. */
  readonly gravity: number;
  /** Air drag on world velocity, 1/s. */
  readonly drag: number;
  readonly maxAngle: number;
}

export const SPRING_TUNING: SpringTuning = {
  frequency: 1.7,
  falloff: 0.82,
  zeta: 0.42,
  gravity: 0.45,
  drag: 0.8,
  maxAngle: (25 * Math.PI) / 180,
};

const STEP = 1 / 120;

/**
 * Light spring "physics" for hair and ribbons on models without dynamic rigid bodies
 * (DESIGN §7.10). Each segment's tip is a damped point mass pulled toward where the
 * animated skeleton puts it; the bone is then turned to point at the simulated tip,
 * within 25° of its animated direction. Runs on the pose before it goes to the
 * runtime, so skinning, append and IK all see the result.
 */
export class SpringChains {
  readonly chains: readonly SimChain[];
  enabled = true;
  private accumulator = 0;
  private fresh = true;
  // Scratch, so a frame allocates nothing.
  private readonly position = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly rest = new Vector3();
  private readonly previousRest = new Vector3();
  private readonly goal = new Vector3();
  private readonly dir = new Vector3();
  private readonly restDir = new Vector3();
  private readonly goalVelocity = new Vector3();
  private readonly start = new Vector3();
  private readonly step = new Vector3();
  private readonly accel = new Vector3();
  private readonly rel = new Vector3();
  private readonly fix = new Vector3();
  private readonly local = new Quaternion();
  private readonly delta = new Quaternion();
  private readonly inverse = new Quaternion();
  private readonly limit = new Quaternion();

  constructor(
    private readonly rig: ChainRig,
    chains: readonly (readonly number[])[],
    height: number,
    private readonly tuning: SpringTuning = SPRING_TUNING,
  ) {
    const minLength = Math.max(1e-4, height * 0.004);
    this.chains = chains
      .map((bones): SimChain => {
        let depth = 0;
        const segments = bones.map((bone, k): Segment | null => {
          const next = bones[k + 1];
          if (next === undefined) return null;
          const offset = rig.restPosition(next, new Vector3()).sub(rig.restPosition(bone, new Vector3()));
          const length = offset.length();
          if (length < minLength) return null;
          const omega = 2 * Math.PI * tuning.frequency * tuning.falloff ** depth++;
          return { bone, offset, length, omega, tail: new Vector3(), velocity: new Vector3(), previousGoal: new Vector3() };
        });
        return { root: bones[0] ?? -1, bones, segments };
      })
      .filter((c) => c.segments.some((s) => s !== null));
  }

  get segmentCount(): number {
    return this.chains.reduce((n, c) => n + c.segments.filter((s) => s !== null).length, 0);
  }

  /** Drops all momentum; the next update starts from the animated pose. */
  reset(): void {
    this.fresh = true;
    this.accumulator = 0;
  }

  update(dt: number): void {
    if (!this.enabled || this.chains.length === 0) return;
    if (dt > 0.25) this.reset();
    let steps = 0;
    if (!this.fresh) {
      this.accumulator += dt;
      steps = Math.min(12, Math.floor(this.accumulator / STEP));
      this.accumulator -= steps * STEP;
      if (this.accumulator > STEP) this.accumulator = 0;
    }
    for (const chain of this.chains) this.updateChain(chain, steps, dt);
    this.fresh = false;
  }

  private updateChain(chain: SimChain, steps: number, dt: number): void {
    const { position, rotation, rest, previousRest, goal, dir, restDir, local, delta, inverse } = this;
    const parent = this.rig.parentOf(chain.root);
    if (parent >= 0) {
      const base = this.rig.worldTransform(parent);
      position.copy(base.position);
      rotation.copy(base.rotation);
      this.rig.restPosition(parent, previousRest);
    } else {
      position.set(0, 0, 0);
      rotation.identity();
      previousRest.set(0, 0, 0);
    }
    for (let k = 0; k < chain.bones.length; k++) {
      const bone = chain.bones[k] ?? -1;
      this.rig.restPosition(bone, rest);
      position.add(dir.copy(rest).sub(previousRest).applyQuaternion(rotation));
      previousRest.copy(rest);
      rotation.multiply(this.rig.localRotation(bone, local));

      const seg = chain.segments[k];
      if (!seg) continue;
      restDir.copy(seg.offset).applyQuaternion(rotation).normalize();
      this.hang(seg, restDir, goal);
      goal.multiplyScalar(seg.length).add(position);

      if (this.fresh) {
        seg.tail.copy(goal);
        seg.velocity.set(0, 0, 0);
      } else if (steps > 0) {
        this.integrate(seg, steps, dt);
      }
      seg.previousGoal.copy(goal);

      this.constrain(seg);
      dir.copy(seg.tail).sub(position).normalize();
      delta.setFromUnitVectors(restDir, dir);
      // World delta → bone-local: R⁻¹ · Δ · R, where R is the bone's world rotation.
      local.copy(inverse.copy(rotation).invert()).multiply(delta).multiply(rotation);
      this.rig.rotate(bone, local);
      rotation.premultiply(delta);
    }
  }

  /**
   * Gravity relative to the modelled rest: when the head tips, a strand partly keeps
   * its rest angle to the vertical instead of tipping with it. Turning and the rest
   * pose are unaffected, so hair keeps the shape it was modelled with. Writes the
   * goal direction (unit) into `out`.
   */
  private hang(seg: Segment, animated: Vector3, out: Vector3): void {
    out.copy(animated);
    const g = this.tuning.gravity;
    if (g <= 0) return;
    const restAngle = Math.acos(Math.min(1, Math.max(-1, -seg.offset.y / seg.length)));
    const angle = Math.acos(Math.min(1, Math.max(-1, -animated.y)));
    const axis = this.fix.set(animated.z, 0, -animated.x); // animated × down: turning about it moves toward down
    const len = axis.length();
    if (len < 1e-6 || Math.abs(angle - restAngle) < 1e-6) return;
    this.limit.setFromAxisAngle(axis.divideScalar(len), (angle - restAngle) * g);
    out.applyQuaternion(this.limit);
  }

  /** Semi-implicit Euler at a fixed 120 Hz, the goal interpolated across the frame. */
  private integrate(seg: Segment, steps: number, dt: number): void {
    const { zeta, drag } = this.tuning;
    const { goal, goalVelocity, start, step, accel, rel } = this;
    const w = seg.omega;
    // Damping acts relative to the goal's own motion, so a steadily turning head
    // carries the hair instead of leaving it behind.
    goalVelocity.copy(goal).sub(seg.previousGoal).divideScalar(Math.max(dt, 1e-4));
    start.copy(seg.previousGoal);
    step.copy(goal).sub(seg.previousGoal).divideScalar(steps);
    for (let i = 0; i < steps; i++) {
      start.add(step);
      rel.copy(seg.velocity).sub(goalVelocity);
      accel
        .copy(start)
        .sub(seg.tail)
        .multiplyScalar(w * w)
        .addScaledVector(rel, -2 * zeta * w)
        .addScaledVector(seg.velocity, -drag);
      seg.velocity.addScaledVector(accel, STEP);
      seg.tail.addScaledVector(seg.velocity, STEP);
    }
  }

  /** Keeps the tip at the segment's length and within the angle limit of its animated direction. */
  private constrain(seg: Segment): void {
    const { position: anchor, restDir, dir, fix, limit } = this;
    dir.copy(seg.tail).sub(anchor);
    const len = dir.length();
    if (len < 1e-6) dir.copy(restDir);
    else dir.divideScalar(len);
    const angle = dir.angleTo(restDir);
    if (angle > this.tuning.maxAngle) {
      limit.setFromUnitVectors(restDir, dir);
      limit.slerpQuaternions(this.inverse.identity(), limit, this.tuning.maxAngle / angle);
      dir.copy(restDir).applyQuaternion(limit);
    }
    dir.multiplyScalar(seg.length).add(anchor);
    // Cancel the velocity the constraint removed, so the tip doesn't keep pushing.
    fix.copy(dir).sub(seg.tail);
    const fixLength = fix.length();
    if (fixLength > 1e-9) {
      fix.divideScalar(fixLength);
      const into = seg.velocity.dot(fix);
      if (into < 0) seg.velocity.addScaledVector(fix, -into);
    }
    seg.tail.copy(dir);
  }
}

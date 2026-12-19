import { Quaternion, Vector3 } from 'three';
import { clamp } from '../motion/damp';
import { SmoothNoise } from '../motion/noise';
import { Rng } from '../motion/rng';
import type { CharacterRig } from '../rig/CharacterRig';
import { mmdBodyRotation } from '../rig/coords';
import { Blinker } from './blink';
import { Breath } from './breath';
import { IdleGaze } from './gaze';
import { LookAt, type LookPose } from './lookAt';
import { findSecondaryChains, SpringChains } from './secondary';
import { WeightShift } from './weightShift';

const DEG = Math.PI / 180;

/** How each behaviour found its way onto this model (DESIGN §7.11). */
export interface LifeCapabilities {
  readonly blink: 'blink' | 'blink-pair' | 'wink-pair' | null;
  readonly eyes: 'both' | 'each' | null;
  readonly head: boolean;
  readonly neck: boolean;
  readonly breathing: boolean;
  /** 'ik': hips move and leg IK keeps the feet planted; 'sway': rotation only. */
  readonly weightShift: 'ik' | 'sway' | null;
  readonly secondaryChains: number;
  readonly secondaryBones: readonly number[];
}

export interface LifeFrame {
  /** World point she looks toward (three.js space). */
  readonly target: Vector3;
  /** A finger or cursor is holding her attention. */
  readonly engaged: boolean;
}

export interface LifeOptions {
  readonly seed?: number;
  /** Between the eyes, three.js world space, rest pose. */
  readonly eyeOrigin: Vector3;
  /** Model height, world units. */
  readonly height: number;
  /** Bones under real physics, left to Bullet. */
  readonly physicsBones?: ReadonlySet<number>;
}

/**
 * The life engine's composer (DESIGN §7.12). Each layer produces small, bounded
 * offsets; the composer turns them into bone-local rotations and morph weights on top
 * of the relaxed stance, in a fixed order, then runs the secondary chains on the
 * finished pose.
 */
export class Life {
  readonly blink: Blinker;
  readonly breath: Breath;
  readonly weight: WeightShift;
  readonly gaze: IdleGaze;
  readonly look: LookAt;
  readonly springs: SpringChains;
  readonly capabilities: LifeCapabilities;
  /** Extra eye closure from reactions or pinned expressions, 0…1 (M3). */
  smileEyes = 0;
  /** Morphs pinned elsewhere suspend blinking. */
  blinkSuspended = false;

  private readonly rig: CharacterRig;
  private readonly eyeOrigin: Vector3;
  private readonly height: number;
  private readonly headNoise: SmoothNoise;
  private readonly headNoise2: SmoothNoise;
  private readonly eyeBones: readonly number[];
  private readonly blinkMorphs: readonly number[];
  private time = 0;
  private readonly q = new Quaternion();
  private readonly qs = new Quaternion();
  private readonly dir = new Vector3();
  private readonly aim = { yaw: 0, pitch: 0 };

  constructor(rig: CharacterRig, options: LifeOptions) {
    this.rig = rig;
    const rng = new Rng(options.seed ?? (Date.now() ^ 0x5f3759df));
    this.blink = new Blinker(rng);
    this.breath = new Breath(rng);
    this.weight = new WeightShift(rng);
    this.gaze = new IdleGaze(rng);
    this.look = new LookAt();
    this.eyeOrigin = options.eyeOrigin.clone();
    this.height = Math.max(options.height, 1e-3);
    this.headNoise = new SmoothNoise(Math.floor(rng.next() * 1e9), 0.07);
    this.headNoise2 = new SmoothNoise(Math.floor(rng.next() * 1e9), 0.09);

    const b = rig.boneMap.indices;
    const m = rig.morphMap.indices;
    const bones = rig.model.bones;
    const eyesHaveChildren = b.eyes !== undefined && bones.some((bone) => bone.appendTransform?.parentIndex === b.eyes);
    const eachEye = [b.eyeL, b.eyeR].filter((i): i is number => i !== undefined);
    this.eyeBones = eyesHaveChildren && b.eyes !== undefined ? [b.eyes] : eachEye;

    let blink: LifeCapabilities['blink'] = null;
    if (m.blink !== undefined) {
      blink = 'blink';
      this.blinkMorphs = [m.blink];
    } else if (m.blinkL !== undefined && m.blinkR !== undefined) {
      blink = 'blink-pair';
      this.blinkMorphs = [m.blinkL, m.blinkR];
    } else if (m.winkL !== undefined && m.winkR !== undefined) {
      blink = 'wink-pair';
      this.blinkMorphs = [m.winkL, m.winkR];
    } else {
      this.blinkMorphs = [];
    }

    const chains = findSecondaryChains(bones, options.physicsBones);
    this.springs = new SpringChains(rig, chains, this.height);
    const hasLegIk = b.legIkL !== undefined && b.legIkR !== undefined && b.center !== undefined;
    this.capabilities = {
      blink,
      eyes: this.eyeBones.length === 0 ? null : eyesHaveChildren ? 'both' : 'each',
      head: b.head !== undefined,
      neck: b.neck !== undefined,
      breathing: b.upperBody !== undefined,
      weightShift: hasLegIk ? 'ik' : b.lowerBody !== undefined || b.upperBody !== undefined ? 'sway' : null,
      secondaryChains: this.springs.chains.length,
      secondaryBones: this.springs.chains.flatMap((c) => c.bones),
    };
  }

  /** Direction from between her eyes to a world point, in body angles (written into `out`). */
  aimAt(target: Vector3, out: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 }): { yaw: number; pitch: number } {
    const d = this.dir.copy(target).sub(this.eyeOrigin);
    const flat = Math.hypot(d.x, d.z);
    // She faces +Z in three.js space; +X is her left.
    out.yaw = Math.atan2(d.x, d.z);
    out.pitch = Math.atan2(d.y, Math.max(flat, 1e-4));
    return out;
  }

  /** Starts with everything settled on the target, so the first frame has no swing. */
  settle(target: Vector3): void {
    const aim = this.aimAt(target);
    this.look.snap(aim.yaw, aim.pitch);
    this.springs.reset();
  }

  /** Advances every layer by `dt` and writes the frame into the rig's pose (after `rig.beginFrame()`). */
  step(dt: number, frame: LifeFrame): void {
    this.update(dt, frame);
    this.apply(dt);
  }

  private update(dt: number, frame: LifeFrame): void {
    this.time += dt;
    this.gaze.setEngaged(frame.engaged);
    this.breath.update(dt);
    this.weight.update(dt);
    const offsets = this.gaze.update(dt);
    // A slow wander of the head alone; the eyes stay on target and counter-rotate.
    offsets.headYaw += this.headNoise.at(this.time) * 1.1 * DEG;
    offsets.headPitch += this.headNoise2.at(this.time) * 0.8 * DEG;
    this.aimAt(frame.target, this.aim);
    this.look.update(dt, this.aim.yaw, this.aim.pitch, offsets);
    if (this.look.jump > 20 * DEG) this.blink.trigger();
    this.look.jump = 0;
    this.gaze.jump = 0;
    this.blink.update(dt);
  }

  private apply(dt: number): void {
    const rig = this.rig;
    const b = rig.boneMap.indices;
    const look = this.look.pose;

    // Weight shift: hips over one leg, an S-curve up the spine.
    const side = this.weight.side;
    const sway = this.weight.sway;
    if (this.capabilities.weightShift === 'ik') {
      const amp = this.height * 0.012;
      rig.translate(b.center, side * amp + sway * amp * 0.12, 0, 0);
      // Soft knees: a touch lower while the weight is on one leg.
      rig.translate(b.groove ?? b.center, 0, -this.height * (0.0018 + 0.0042 * Math.abs(side)), 0);
    }
    const scale = this.capabilities.weightShift === 'ik' ? 1 : 0.5;
    // Left hip up when the weight is on the left leg.
    this.turn(b.lowerBody, 0, 0, -1.6 * DEG * side * scale);

    // Breathing: chest lifts and tips back a hair; the neck counters so the head stays put.
    const breath = this.capabilities.breathing ? this.breath.value : 0;
    const bodyYaw = look.bodyYaw;
    const upper2 = b.upperBody2 !== undefined && b.upperBody2 !== b.upperBody;
    this.turn(b.upperBody, bodyYaw * (upper2 ? 0.5 : 1) + sway * 0.5 * DEG, 0.6 * DEG * breath, -2.2 * DEG * side * scale + sway * 0.3 * DEG);
    if (upper2) this.turn(b.upperBody2, bodyYaw * 0.5, 0.4 * DEG * breath, 2.6 * DEG * side * scale);
    const shoulderLift = 0.5 * DEG * breath;
    this.turn(b.shoulderL, 0, 0, -shoulderLift);
    this.turn(b.shoulderR, 0, 0, shoulderLift);

    this.turn(b.neck, look.neckYaw, look.neckPitch - 0.85 * DEG * breath, -0.8 * DEG * side * scale);
    this.turn(b.head, look.headYaw, look.headPitch, look.headRoll);
    for (const eye of this.eyeBones) this.turn(eye, look.eyeYaw, look.eyePitch, 0);

    // Lids: blink, minus what a smile already closes; lids follow the eyes down a little.
    if (!this.blinkSuspended) {
      const lookingDown = clamp(-(look.eyePitch + look.headPitch + look.neckPitch) / (20 * DEG), 0, 1) * 0.22;
      const lid = Math.max(this.blink.value, lookingDown) * (1 - clamp(this.smileEyes, 0, 1));
      for (const morph of this.blinkMorphs) rig.setMorph(morph, Math.max(rig.morphWeight(morph), lid));
    }

    // Last: hair and ribbons react to the finished pose.
    this.springs.update(dt);
  }

  get lookPose(): Readonly<LookPose> {
    return this.look.pose;
  }

  get aimAngles(): Readonly<{ yaw: number; pitch: number }> {
    return this.aim;
  }

  private turn(bone: number | undefined, yaw: number, pitch: number, roll: number): void {
    if (bone === undefined || (yaw === 0 && pitch === 0 && roll === 0)) return;
    this.rig.rotate(bone, mmdBodyRotation(this.q, yaw, pitch, roll, this.qs));
  }
}

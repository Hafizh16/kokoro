import { clamp, softClamp } from '../motion/damp';
import { Spring } from '../motion/spring';
import type { GazeOffsets } from './gaze';

const DEG = Math.PI / 180;

export const LOOK_LIMITS = {
  eyeYaw: 14 * DEG,
  eyePitch: 9 * DEG,
  /** Combined head and neck. */
  headYaw: 42 * DEG,
  headPitchDown: 18 * DEG,
  headPitchUp: 24 * DEG,
  /** The upper body joins beyond this much yaw… */
  bodyStart: 25 * DEG,
  /** …up to this much. */
  bodyMax: 10 * DEG,
  /** Head roll per radian of yaw: a small curious tilt toward where she looks. */
  rollPerYaw: 0.12,
  /** Raw target jumps beyond this are saccades: the filter is skipped. */
  saccade: 10 * DEG,
} as const;

/** Bone-local angles, radians. Yaw > 0 turns toward her left, pitch > 0 looks up, roll > 0 tilts the crown to her left. */
export interface LookPose {
  eyeYaw: number;
  eyePitch: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  neckYaw: number;
  neckPitch: number;
  bodyYaw: number;
}

/** Asymmetric soft clamp: tanh knees at −down and +up. */
function softRange(value: number, down: number, up: number): number {
  return value >= 0 ? softClamp(value, up) : softClamp(value, down);
}

const NO_OFFSETS: GazeOffsets = { eyeYaw: 0, eyePitch: 0, headYaw: 0, headPitch: 0 };

/**
 * Distributes a gaze direction over eyes, neck, head and upper body (DESIGN §7.7).
 * Eyes lead because their spring is fastest and they aim at whatever the head has
 * not covered yet; as the head arrives the eyes settle back toward centre.
 */
export class LookAt {
  readonly pose: LookPose = { eyeYaw: 0, eyePitch: 0, headYaw: 0, headPitch: 0, headRoll: 0, neckYaw: 0, neckPitch: 0, bodyYaw: 0 };
  /** Largest target jump since the caller last cleared it, radians. */
  jump = 0;

  private readonly targetYaw = new Spring(0.03, 1);
  private readonly targetPitch = new Spring(0.03, 1);
  private readonly eyeYaw = new Spring(0.016, 1);
  private readonly eyePitch = new Spring(0.016, 1);
  private readonly headYaw = new Spring(0.085, 0.85);
  private readonly headPitch = new Spring(0.085, 0.85);
  private readonly neckYaw = new Spring(0.11, 0.85);
  private readonly neckPitch = new Spring(0.11, 0.85);
  private readonly bodyYaw = new Spring(0.22, 1);

  /** Gives the head a push (reactions); the springs overshoot and settle. */
  kick(yawVelocity: number, pitchVelocity: number): void {
    this.headYaw.impulse(yawVelocity);
    this.headPitch.impulse(pitchVelocity);
  }

  /** Puts everything at rest on the target, without motion. */
  snap(yaw: number, pitch: number): void {
    this.targetYaw.snap(yaw);
    this.targetPitch.snap(pitch);
    const goals = this.goals(yaw, pitch);
    this.bodyYaw.snap(goals.body);
    this.neckYaw.snap(goals.headNeckYaw * 0.4);
    this.headYaw.snap(goals.headNeckYaw * 0.6);
    this.neckPitch.snap(goals.headNeckPitch * 0.4);
    this.headPitch.snap(goals.headNeckPitch * 0.6);
    this.eyeYaw.snap(clamp(yaw - goals.body - goals.headNeckYaw, -LOOK_LIMITS.eyeYaw, LOOK_LIMITS.eyeYaw));
    this.eyePitch.snap(clamp(pitch - goals.headNeckPitch, -LOOK_LIMITS.eyePitch, LOOK_LIMITS.eyePitch));
    this.writePose();
  }

  /** `yaw`/`pitch`: direction to the target from between the eyes, in body space. */
  update(dt: number, yaw: number, pitch: number, offsets: GazeOffsets = NO_OFFSETS): LookPose {
    const dy = yaw - this.targetYaw.value;
    const dp = pitch - this.targetPitch.value;
    const jump = Math.hypot(dy, dp);
    if (jump > LOOK_LIMITS.saccade) {
      this.targetYaw.snap(yaw);
      this.targetPitch.snap(pitch);
      this.jump = Math.max(this.jump, jump);
    } else {
      this.targetYaw.target = yaw;
      this.targetPitch.target = pitch;
      this.targetYaw.update(dt);
      this.targetPitch.update(dt);
    }
    const ty = this.targetYaw.value;
    const tp = this.targetPitch.value;

    const goals = this.goals(ty + offsets.headYaw, tp + offsets.headPitch);
    this.bodyYaw.target = goals.body;
    this.neckYaw.target = goals.headNeckYaw * 0.4;
    this.headYaw.target = goals.headNeckYaw * 0.6;
    this.neckPitch.target = goals.headNeckPitch * 0.4;
    this.headPitch.target = goals.headNeckPitch * 0.6;
    this.bodyYaw.update(dt);
    this.neckYaw.update(dt);
    this.headYaw.update(dt);
    this.neckPitch.update(dt);
    this.headPitch.update(dt);

    // Eyes cover whatever the head has not reached yet (vestibulo-ocular style).
    const carriedYaw = this.bodyYaw.value + this.neckYaw.value + this.headYaw.value;
    const carriedPitch = this.neckPitch.value + this.headPitch.value;
    this.eyeYaw.target = softClamp(ty + offsets.eyeYaw - carriedYaw, LOOK_LIMITS.eyeYaw);
    this.eyePitch.target = softClamp(tp + offsets.eyePitch - carriedPitch, LOOK_LIMITS.eyePitch);
    this.eyeYaw.update(dt);
    this.eyePitch.update(dt);

    this.writePose();
    return this.pose;
  }

  private goals(yaw: number, pitch: number): { body: number; headNeckYaw: number; headNeckPitch: number } {
    // Targets behind her saturate instead of wrapping round.
    const h = softClamp(yaw, 75 * DEG);
    const beyond = Math.max(0, Math.abs(h) - LOOK_LIMITS.bodyStart);
    const body = Math.sign(h) * softClamp(beyond * 0.45, LOOK_LIMITS.bodyMax);
    const rest = h - body;
    // The eyes keep a share at rest, so small looks are mostly eyes with a little head.
    const eyeShareYaw = softClamp(rest * 0.3, 9 * DEG);
    const headNeckYaw = softClamp(rest - eyeShareYaw, LOOK_LIMITS.headYaw);
    const eyeSharePitch = softClamp(pitch * 0.3, 6 * DEG);
    const headNeckPitch = softRange(pitch - eyeSharePitch, LOOK_LIMITS.headPitchDown, LOOK_LIMITS.headPitchUp);
    return { body, headNeckYaw, headNeckPitch };
  }

  private writePose(): void {
    const p = this.pose;
    p.eyeYaw = this.eyeYaw.value;
    p.eyePitch = this.eyePitch.value;
    p.headYaw = this.headYaw.value;
    p.headPitch = this.headPitch.value;
    p.neckYaw = this.neckYaw.value;
    p.neckPitch = this.neckPitch.value;
    p.bodyYaw = this.bodyYaw.value;
    p.headRoll = (p.headYaw + p.neckYaw + p.bodyYaw) * LOOK_LIMITS.rollPerYaw;
  }
}

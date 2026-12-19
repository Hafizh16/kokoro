import type { Rng } from '../motion/rng';

const DEG = Math.PI / 180;

/** Offsets added to the look target, radians. Eyes take all of them, the head part. */
export interface GazeOffsets {
  eyeYaw: number;
  eyePitch: number;
  headYaw: number;
  headPitch: number;
}

interface Excursion {
  readonly yaw: number;
  readonly pitch: number;
  /** Share the head follows. */
  readonly head: number;
  readonly start: number;
  readonly hold: number;
  /** Ramp in and out, s; 0 for a saccade-style step. */
  readonly ramp: number;
}

/**
 * Idle gaze (DESIGN §7.6): micro-saccades, glances away "as if thinking", and after a
 * long quiet spell an occasional slow look around the room. Offsets are steps for the
 * eyes (the eye spring turns them into ~45 ms saccades) and ramps for look-arounds.
 */
export class IdleGaze {
  readonly offsets: GazeOffsets = { eyeYaw: 0, eyePitch: 0, headYaw: 0, headPitch: 0 };
  /** Size of the latest jump of the eye target, radians; read and cleared by the caller. */
  jump = 0;
  private time = 0;
  private idleFor = 0;
  private readonly micro = { yaw: 0, pitch: 0 };
  private nextMicro: number;
  private nextGlance: number;
  private nextLookAround: number;
  private excursion: Excursion | null = null;
  private engaged = false;

  constructor(private readonly rng: Rng) {
    this.nextMicro = rng.range(0.4, 2.5);
    this.nextGlance = rng.range(6, 14);
    this.nextLookAround = Infinity;
  }

  /**
   * `engaged`: something real holds her attention (a finger), so she does not glance
   * away; any interaction also resets the inactivity clock.
   */
  setEngaged(engaged: boolean): void {
    if (engaged) {
      this.idleFor = 0;
      if (this.excursion) this.endExcursion();
    }
    this.engaged = engaged;
  }

  /** Any input at all: she is not alone any more. */
  noteActivity(): void {
    this.idleFor = 0;
    this.nextLookAround = Infinity;
  }

  update(dt: number): GazeOffsets {
    this.time += dt;
    this.idleFor += dt;

    if (this.time >= this.nextMicro) {
      const amp = this.rng.range(1, 3) * DEG;
      const angle = this.rng.range(0, Math.PI * 2);
      // Micro-saccades wander around the target rather than drifting away from it.
      const yaw = this.micro.yaw * 0.3 + Math.cos(angle) * amp;
      const pitch = this.micro.pitch * 0.3 + Math.sin(angle) * amp * 0.7;
      this.micro.yaw = yaw;
      this.micro.pitch = pitch;
      this.nextMicro = this.time + this.rng.range(0.4, 2.5);
    }

    if (this.excursion && this.time >= this.excursion.start + this.excursion.hold + this.excursion.ramp) this.endExcursion();

    if (!this.engaged && !this.excursion) {
      if (this.idleFor > 45 && this.nextLookAround === Infinity) this.nextLookAround = this.time + this.rng.range(1, 4);
      if (this.time >= this.nextLookAround) {
        this.startLookAround();
      } else if (this.time >= this.nextGlance) {
        this.startGlance();
      }
    }

    const previousYaw = this.offsets.eyeYaw;
    const previousPitch = this.offsets.eyePitch;
    let eyeYaw = this.micro.yaw;
    let eyePitch = this.micro.pitch;
    let headYaw = 0;
    let headPitch = 0;
    const ex = this.excursion;
    if (ex) {
      const k = this.envelope(ex);
      eyeYaw += ex.yaw * k;
      eyePitch += ex.pitch * k;
      headYaw = ex.yaw * ex.head * k;
      headPitch = ex.pitch * ex.head * k;
    }
    this.offsets.eyeYaw = eyeYaw;
    this.offsets.eyePitch = eyePitch;
    this.offsets.headYaw = headYaw;
    this.offsets.headPitch = headPitch;
    const jump = Math.hypot(eyeYaw - previousYaw, eyePitch - previousPitch);
    if (jump > this.jump) this.jump = jump;
    return this.offsets;
  }

  private envelope(ex: Excursion): number {
    const t = this.time - ex.start;
    if (ex.ramp <= 0) return t < ex.hold ? 1 : 0;
    const up = Math.min(1, t / ex.ramp);
    const down = Math.min(1, Math.max(0, (ex.start + ex.hold + ex.ramp - this.time) / ex.ramp));
    const s = Math.min(up, down);
    return s * s * (3 - 2 * s);
  }

  private startGlance(): void {
    const down = this.rng.chance(0.35);
    const amp = this.rng.range(8, 15) * DEG;
    this.excursion = {
      yaw: down ? this.rng.range(-4, 4) * DEG : this.rng.sign() * amp,
      pitch: down ? -amp * 0.8 : this.rng.range(-3, 2) * DEG,
      head: 0.3,
      start: this.time,
      hold: this.rng.range(0.8, 2),
      ramp: 0,
    };
  }

  private startLookAround(): void {
    this.excursion = {
      yaw: this.rng.sign() * this.rng.range(18, 32) * DEG,
      pitch: this.rng.range(-5, 7) * DEG,
      head: 0.75,
      start: this.time,
      hold: this.rng.range(1.4, 2.6),
      ramp: this.rng.range(0.7, 1.1),
    };
    this.nextLookAround = this.time + this.rng.range(10, 22);
  }

  private endExcursion(): void {
    this.excursion = null;
    this.nextGlance = this.time + this.rng.range(6, 14);
  }
}

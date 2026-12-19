import { MathUtils, Vector3, type PerspectiveCamera } from 'three';
import { clamp, easeInOutCubic } from '../motion/damp';

/** Where the character is, in three.js world units, measured from her bones. */
export interface Framing {
  /** Top of the head. */
  readonly height: number;
  /** Floor level (lowest foot point). */
  readonly floor: number;
  /** Eye-line height. */
  readonly faceY: number;
  readonly kneeY: number;
  readonly centerX: number;
  readonly centerZ: number;
}

interface Shot {
  targetY: number;
  distance: number;
  yaw: number;
  pitch: number;
}

const FOV = 30;
const PITCH_MIN = MathUtils.degToRad(-5);
const PITCH_MAX = MathUtils.degToRad(35);
/** Orbit inertia decays with this time constant (DESIGN §8.2). */
const INERTIA_TAU = 0.3;
/** How quickly the rendered camera follows its goal (critically damped). */
const FOLLOW_LAMBDA = 18;
const RESET_MS = 600;
const ORBIT_RAD_PER_PX = 0.0065;
/** A flick carries on for this fraction of its speed × τ; 1200 px/s coasts about 80°. */
const FLING_GAIN = 0.6;
/** Below about 1°/s the coast is invisible; stop it cleanly. */
const FLING_STOP = 0.02;

function halfTan(): number {
  return Math.tan(MathUtils.degToRad(FOV / 2));
}

/** Pure framing maths, exported for tests. */
export function homeShot(framing: Framing, aspect: number): Shot {
  const h = framing.height - framing.floor;
  const t = halfTan();
  if (aspect >= 1) {
    // Landscape: knees up (a three-quarter shot), with a little headroom.
    const bottom = framing.floor + (framing.kneeY - framing.floor) * 0.9;
    const top = framing.height + h * 0.05;
    const span = top - bottom;
    return { targetY: bottom + span / 2, distance: span / 2 / t, yaw: 0, pitch: MathUtils.degToRad(4) };
  }
  // Portrait: the whole figure; width rarely binds at fov 30 with a standing pose.
  const span = h * 1.12;
  const targetY = framing.floor + h * 0.5;
  const fitHeight = span / 2 / t;
  const fitWidth = (h * 0.42) / (t * aspect);
  return { targetY, distance: Math.max(fitHeight, fitWidth), yaw: 0, pitch: MathUtils.degToRad(4) };
}

export function zoomLimits(framing: Framing, aspect: number): { min: number; max: number } {
  const h = framing.height - framing.floor;
  const t = halfTan();
  const face = (h * 0.1) / t / Math.min(1, aspect);
  const whole = Math.max(homeShot(framing, Math.min(aspect, 0.99)).distance, homeShot(framing, aspect).distance) * 1.2;
  return { min: face, max: whole };
}

/**
 * Orbit camera around the character: spherical coordinates with a goal and a damped
 * follower, inertia after a fling, pinch zoom that drifts the target toward her
 * face, two-finger vertical pan, and an eased reset.
 */
export class CameraRig {
  private framing: Framing | null = null;
  private aspect = 1;
  private readonly goal: Shot = { targetY: 1, distance: 5, yaw: 0, pitch: 0 };
  private readonly current: Shot = { targetY: 1, distance: 5, yaw: 0, pitch: 0 };
  private home: Shot = { targetY: 1, distance: 5, yaw: 0, pitch: 0 };
  private panOffset = 0;
  private velocity = { yaw: 0, pitch: 0 };
  private reset: { from: Shot; fromPan: number; elapsed: number } | null = null;
  private limits = { min: 1, max: 10 };
  private readonly target = new Vector3();
  private readonly reducedMotion: () => boolean;
  /** True while the user has moved the camera away from home. */
  private moved = false;

  constructor(
    readonly camera: PerspectiveCamera,
    options: { reducedMotion?: () => boolean } = {},
  ) {
    camera.fov = FOV;
    this.reducedMotion = options.reducedMotion ?? (() => false);
  }

  get isAtHome(): boolean {
    return !this.moved;
  }

  /** Sets the character to frame. Snaps when `immediate`, otherwise eases there. */
  frame(framing: Framing, aspect: number, immediate: boolean): void {
    this.framing = framing;
    this.aspect = aspect;
    this.home = homeShot(framing, aspect);
    this.limits = zoomLimits(framing, aspect);
    const h = framing.height - framing.floor;
    this.camera.near = Math.max(0.01, h * 0.01);
    this.camera.far = h * 60;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (immediate) {
      Object.assign(this.goal, this.home);
      Object.assign(this.current, this.home);
      this.panOffset = 0;
      this.velocity = { yaw: 0, pitch: 0 };
      this.reset = null;
      this.moved = false;
      this.apply();
    } else {
      this.resetView();
    }
  }

  /** Viewport change: keeps the user's view unless they're at home, then re-frames. */
  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (!this.framing) {
      this.aspect = aspect;
      return;
    }
    const crossed = aspect >= 1 !== this.aspect >= 1;
    this.aspect = aspect;
    this.home = homeShot(this.framing, aspect);
    this.limits = zoomLimits(this.framing, aspect);
    if (crossed || !this.moved) this.resetView();
    else this.goal.distance = clamp(this.goal.distance, this.limits.min, this.limits.max);
  }

  orbit(dxPx: number, dyPx: number): void {
    this.cancelReset();
    this.goal.yaw -= dxPx * ORBIT_RAD_PER_PX;
    this.goal.pitch = clamp(this.goal.pitch + dyPx * ORBIT_RAD_PER_PX, PITCH_MIN, PITCH_MAX);
    this.velocity = { yaw: 0, pitch: 0 };
    this.moved = true;
  }

  /** Release velocity in px/s from the gesture recogniser. */
  fling(vxPx: number, vyPx: number): void {
    const scale = FLING_GAIN * (this.reducedMotion() ? 0.4 : 1);
    this.velocity = { yaw: -vxPx * ORBIT_RAD_PER_PX * scale, pitch: vyPx * ORBIT_RAD_PER_PX * scale };
  }

  /** `scale` > 1 zooms in (fingers apart). */
  zoom(scale: number): void {
    if (!(scale > 0) || !Number.isFinite(scale)) return;
    this.cancelReset();
    this.goal.distance = clamp(this.goal.distance / scale, this.limits.min, this.limits.max);
    this.moved = true;
  }

  /** Two-finger vertical drag, in pixels; content follows the fingers. */
  pan(dyPx: number, viewportHeight: number): void {
    if (!this.framing || viewportHeight <= 0) return;
    this.cancelReset();
    const worldPerPx = (2 * this.current.distance * halfTan()) / viewportHeight;
    this.panOffset += dyPx * worldPerPx;
    this.clampPan();
    this.moved = true;
  }

  /** Eased return to the home shot (double-tap on the background). */
  resetView(): void {
    this.reset = { from: { ...this.current }, fromPan: this.panOffset, elapsed: 0 };
    this.velocity = { yaw: 0, pitch: 0 };
    this.moved = false;
  }

  update(dt: number): void {
    const step = Math.min(dt, 1 / 20);
    if (this.reset) {
      const duration = (this.reducedMotion() ? RESET_MS * 0.6 : RESET_MS) / 1000;
      this.reset.elapsed += step;
      const k = easeInOutCubic(Math.min(1, this.reset.elapsed / duration));
      const from = this.reset.from;
      // Take the short way round for yaw.
      const yawDelta = Math.atan2(Math.sin(this.home.yaw - from.yaw), Math.cos(this.home.yaw - from.yaw));
      this.current.yaw = from.yaw + yawDelta * k;
      this.current.pitch = MathUtils.lerp(from.pitch, this.home.pitch, k);
      this.current.distance = MathUtils.lerp(from.distance, this.home.distance, k);
      this.current.targetY = MathUtils.lerp(from.targetY, this.home.targetY, k);
      this.panOffset = MathUtils.lerp(this.reset.fromPan, 0, k);
      Object.assign(this.goal, this.current);
      if (k >= 1) this.reset = null;
      this.apply();
      return;
    }

    if (this.velocity.yaw !== 0 || this.velocity.pitch !== 0) {
      this.goal.yaw += this.velocity.yaw * step;
      this.goal.pitch = clamp(this.goal.pitch + this.velocity.pitch * step, PITCH_MIN, PITCH_MAX);
      const decay = Math.exp(-step / INERTIA_TAU);
      this.velocity.yaw *= decay;
      this.velocity.pitch *= decay;
      if (Math.abs(this.velocity.yaw) < FLING_STOP && Math.abs(this.velocity.pitch) < FLING_STOP) this.velocity = { yaw: 0, pitch: 0 };
    }

    // Zooming in drifts the target toward her face, so pinching lands on the face.
    if (this.framing) {
      const zoomT = clamp((this.limits.max * 0.75 - this.goal.distance) / (this.limits.max * 0.75 - this.limits.min), 0, 1);
      const faceBias = easeInOutCubic(zoomT);
      this.goal.targetY = MathUtils.lerp(this.home.targetY, this.framing.faceY, faceBias);
    }

    const f = 1 - Math.exp(-FOLLOW_LAMBDA * step);
    this.current.yaw += (this.goal.yaw - this.current.yaw) * f;
    this.current.pitch += (this.goal.pitch - this.current.pitch) * f;
    this.current.distance += (this.goal.distance - this.current.distance) * f;
    this.current.targetY += (this.goal.targetY - this.current.targetY) * f;
    this.apply();
  }

  private clampPan(): void {
    if (!this.framing) return;
    const base = this.goal.targetY;
    const lo = this.framing.floor - base;
    const hi = this.framing.height - base;
    this.panOffset = clamp(this.panOffset, lo, hi);
  }

  private cancelReset(): void {
    if (this.reset) {
      Object.assign(this.goal, this.current);
      this.reset = null;
    }
  }

  private apply(): void {
    const { yaw, pitch, distance } = this.current;
    const cx = this.framing?.centerX ?? 0;
    const cz = this.framing?.centerZ ?? 0;
    this.target.set(cx, this.current.targetY + this.panOffset, cz);
    const cosP = Math.cos(pitch);
    this.camera.position.set(
      this.target.x + Math.sin(yaw) * cosP * distance,
      this.target.y + Math.sin(pitch) * distance,
      this.target.z + Math.cos(yaw) * cosP * distance,
    );
    this.camera.lookAt(this.target);
  }

  /** Snapshot for the debug overlay and e2e checks. */
  state(): { yaw: number; pitch: number; distance: number; targetY: number; moved: boolean } {
    return { ...this.current, targetY: this.current.targetY + this.panOffset, moved: this.moved };
  }
}

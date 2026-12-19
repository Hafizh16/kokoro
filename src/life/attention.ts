import { Plane, Ray, Vector3, type PerspectiveCamera } from 'three';
import { clamp, easeInOutCubic } from '../motion/damp';
import type { Rng } from '../motion/rng';

/** Screen-edge gaze angle the finger plane is placed for, radians. */
const EDGE_ANGLE = (40 * Math.PI) / 180;

/**
 * Where she looks: at you (the camera) by default, at a finger or cursor while one is
 * there, and on release she keeps looking where it was for a moment before her gaze
 * drifts back to you (DESIGN §7.7).
 */
export class Attention {
  private mode: 'camera' | 'pointer' | 'linger' | 'return' = 'camera';
  private readonly point = new Vector3();
  private readonly from = new Vector3();
  private readonly out = new Vector3();
  private timer = 0;
  private lingerFor = 0;
  private readonly returnFor = 1;
  private readonly plane = new Plane();
  private readonly ray = new Ray();
  private readonly normal = new Vector3();
  private readonly onPlane = new Vector3();

  constructor(private readonly rng: Rng) {}

  get engaged(): boolean {
    return this.mode === 'pointer' || this.mode === 'linger';
  }

  get state(): string {
    return this.mode;
  }

  /**
   * Places a screen point (normalised device coordinates) in front of her face: on a
   * plane facing the camera, between her eyes and the lens, at the depth where the
   * screen edge reads as a ~40° look. Returns false if the ray misses the plane.
   */
  pointAt(ndcX: number, ndcY: number, camera: PerspectiveCamera, eyes: Vector3): boolean {
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360) * Math.max(camera.aspect, 0.4);
    const f = clamp(tanHalf / (Math.tan(EDGE_ANGLE) + tanHalf), 0.15, 0.4);
    camera.getWorldDirection(this.normal);
    this.onPlane.copy(camera.position).sub(eyes).multiplyScalar(f).add(eyes);
    this.plane.setFromNormalAndCoplanarPoint(this.normal, this.onPlane);
    this.ray.origin.copy(camera.position);
    this.ray.direction.set(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
    if (!this.ray.intersectPlane(this.plane, this.point)) return false;
    this.mode = 'pointer';
    return true;
  }

  /** The finger lifted (or the cursor left): linger, then come back to the camera. */
  release(): void {
    if (this.mode !== 'pointer') return;
    this.mode = 'linger';
    this.timer = 0;
    this.lingerFor = this.rng.range(0.6, 1.2);
  }

  update(dt: number, camera: Vector3): Vector3 {
    this.timer += dt;
    switch (this.mode) {
      case 'camera':
        return this.out.copy(camera);
      case 'pointer':
        return this.out.copy(this.point);
      case 'linger':
        if (this.timer >= this.lingerFor) {
          this.mode = 'return';
          this.timer = 0;
          this.from.copy(this.point);
        }
        return this.out.copy(this.point);
      case 'return': {
        const k = easeInOutCubic(this.timer / this.returnFor);
        if (k >= 1) this.mode = 'camera';
        return this.out.copy(this.from).lerp(camera, k);
      }
    }
  }
}

import { MathUtils, Quaternion, Vector3 } from 'three';
import type { BoneMap } from './nameMap';

/**
 * Relaxed stance (DESIGN §7.2). Many models rest in a T-pose; a companion standing
 * like that reads as a mannequin. The stance is computed from each model's own
 * rest skeleton, so T-pose and A-pose models end at the same natural angle.
 *
 * All maths is in MMD model space with rest-aligned bone frames (PMX bones carry no
 * rest rotation), which is the space the runtime's host pose expects.
 */

export interface StanceBone {
  readonly position: readonly [number, number, number];
  readonly parentIndex: number;
}

export interface StanceOptions {
  /** Upper-arm angle below horizontal, degrees. */
  readonly armDropDeg: number;
  /** Forward component of the arm direction, as a fraction of its length. */
  readonly armForward: number;
  /** Elbow bend toward the front, degrees. */
  readonly elbowBendDeg: number;
  /** Curl per finger joint, thumb → little, degrees. */
  readonly fingerCurlDeg: readonly number[];
}

export const DEFAULT_STANCE: StanceOptions = {
  armDropDeg: 72,
  armForward: 0.12,
  elbowBendDeg: 12,
  fingerCurlDeg: [6, 10, 13, 16, 19],
};

/** MMD models face −Z. */
const FORWARD = new Vector3(0, 0, -1);

function position(bones: readonly StanceBone[], index: number): Vector3 {
  const p = bones[index]?.position ?? [0, 0, 0];
  return new Vector3(p[0], p[1], p[2]);
}

function direction(bones: readonly StanceBone[], from: number, to: number): Vector3 | null {
  const d = position(bones, to).sub(position(bones, from));
  return d.lengthSq() > 1e-10 ? d.normalize() : null;
}

/** Degrees below the horizontal plane (positive = pointing down). */
export function angleBelowHorizontal(dir: Vector3): number {
  return MathUtils.radToDeg(Math.asin(MathUtils.clamp(-dir.y, -1, 1)));
}

export function computeRelaxedStance(
  bones: readonly StanceBone[],
  map: BoneMap,
  options: StanceOptions = DEFAULT_STANCE,
): Map<number, Quaternion> {
  const result = new Map<number, Quaternion>();
  const sides = [
    { arm: map.indices.armL, elbow: map.indices.elbowL, wrist: map.indices.wristL, fingers: map.fingers.L },
    { arm: map.indices.armR, elbow: map.indices.elbowR, wrist: map.indices.wristR, fingers: map.fingers.R },
  ];

  for (const side of sides) {
    if (side.arm === undefined || side.elbow === undefined) continue;
    const rest = direction(bones, side.arm, side.elbow);
    if (!rest) continue;

    // Lower the upper arm, unless the author already posed it at least that low.
    const qArm = new Quaternion();
    let upper = rest.clone();
    if (angleBelowHorizontal(rest) < options.armDropDeg - 5) {
      const drop = MathUtils.degToRad(options.armDropDeg);
      const outward = Math.sign(rest.x) || 1;
      const target = new Vector3(outward * Math.cos(drop), -Math.sin(drop), 0)
        .addScaledVector(FORWARD, options.armForward)
        .normalize();
      qArm.setFromUnitVectors(rest, target);
      upper = target;
      result.set(side.arm, qArm);
    }

    // Bend the elbow so the forearm swings toward the front of the body. The axis
    // is found in the final pose, then expressed in the upper arm's local frame.
    const bendAxisWorld = new Vector3().crossVectors(upper, FORWARD);
    if (bendAxisWorld.lengthSq() > 1e-8) {
      const local = bendAxisWorld.normalize().applyQuaternion(qArm.clone().invert());
      result.set(side.elbow, new Quaternion().setFromAxisAngle(local, MathUtils.degToRad(options.elbowBendDeg)));
    }

    // Fingers curl toward the palm. In a T/A rest pose palms face down, so the palm
    // normal is the hand-plane normal with negative Y.
    const root = (slot: number): number | undefined => side.fingers[slot]?.[0];
    const first = root(1) ?? root(2);
    const last = root(4) ?? root(3);
    const middle = root(2) ?? root(1);
    if (side.wrist === undefined || first === undefined || last === undefined || middle === undefined || first === last) continue;
    const handDir = direction(bones, side.wrist, middle);
    const across = direction(bones, last, first);
    if (!handDir || !across) continue;
    const palm = new Vector3().crossVectors(handDir, across).normalize();
    if (palm.y > 0) palm.negate();

    side.fingers.forEach((chain, slot) => {
      const curl = options.fingerCurlDeg[Math.min(slot, options.fingerCurlDeg.length - 1)] ?? 10;
      chain.forEach((joint, jointIndex) => {
        const child = chain[jointIndex + 1];
        const parent = chain[jointIndex - 1];
        const dir =
          (child !== undefined ? direction(bones, joint, child) : null) ??
          (parent !== undefined ? direction(bones, parent, joint) : null) ??
          handDir;
        const axis = new Vector3().crossVectors(dir, palm);
        if (axis.lengthSq() < 1e-8) return;
        // Distal joints curl a little more, as relaxed hands do.
        const angle = MathUtils.degToRad(curl * (1 + jointIndex * 0.2));
        result.set(joint, new Quaternion().setFromAxisAngle(axis.normalize(), angle));
      });
    });
  }
  return result;
}

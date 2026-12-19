import type { Quaternion, Vector3 } from 'three';

/**
 * MMD is left-handed (models face −Z); three.js is right-handed (models face +Z after
 * conversion). The loader mirrors Z: positions map (x, y, z) → (x, y, −z) and rotation
 * quaternions map (x, y, z, w) → (−x, −y, z, w). Both conversions are their own inverse.
 */
export function mmdToThreeVector<T extends Vector3>(v: T): T {
  v.z = -v.z;
  return v;
}

export function mmdToThreeQuaternion<T extends Quaternion>(q: T): T {
  return q.set(-q.x, -q.y, q.z, q.w);
}

export const threeToMmdVector = mmdToThreeVector;
export const threeToMmdQuaternion = mmdToThreeQuaternion;

const qa = { x: 0, y: 0, z: 0 };

function axisAngle(q: Quaternion, axis: 'x' | 'y' | 'z', angle: number): Quaternion {
  const s = Math.sin(angle / 2);
  qa.x = axis === 'x' ? s : 0;
  qa.y = axis === 'y' ? s : 0;
  qa.z = axis === 'z' ? s : 0;
  return q.set(qa.x, qa.y, qa.z, Math.cos(angle / 2));
}

/**
 * A bone-local rotation in MMD space from body-relative angles, so layers never deal
 * with handedness: `yaw` > 0 turns the front toward the model's left (+X in MMD, with
 * the front at −Z), `pitch` > 0 tips the front up (and an upright bone's top back),
 * `roll` > 0 tilts an upright bone's top toward her left. Applied yaw, then pitch,
 * then roll.
 */
export function mmdBodyRotation(out: Quaternion, yaw: number, pitch: number, roll: number, scratch: Quaternion): Quaternion {
  axisAngle(out, 'y', -yaw);
  if (pitch !== 0) out.multiply(axisAngle(scratch, 'x', pitch));
  if (roll !== 0) out.multiply(axisAngle(scratch, 'z', -roll));
  return out;
}

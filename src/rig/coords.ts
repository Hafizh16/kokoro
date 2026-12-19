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

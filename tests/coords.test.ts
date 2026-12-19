import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { mmdToThreeQuaternion, mmdToThreeVector } from '../src/rig/coords';

/** The loader's own conversion for world matrices: S · M · S with S = diag(1, 1, −1). */
const S = new Matrix4().makeScale(1, 1, -1);

describe('MMD ↔ three coordinates', () => {
  it('matches the loader’s Z-mirror for rotations', () => {
    const qMmd = new Quaternion().setFromEuler(new Euler(0.3, -0.7, 0.2, 'YXZ'));
    const expected = new Matrix4().multiplyMatrices(S, new Matrix4().makeRotationFromQuaternion(qMmd)).multiply(S);
    const actual = new Matrix4().makeRotationFromQuaternion(mmdToThreeQuaternion(qMmd.clone()));
    actual.elements.forEach((v, i) => {
      expect(v).toBeCloseTo(expected.elements[i] ?? Number.NaN, 6);
    });
  });

  it('mirrors Z for positions and is its own inverse', () => {
    const v = mmdToThreeVector(new Vector3(1, 2, 3));
    expect(v.toArray()).toEqual([1, 2, -3]);
    expect(mmdToThreeVector(v).toArray()).toEqual([1, 2, 3]);
  });

  it('keeps a rotated point consistent across spaces', () => {
    const qMmd = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 5);
    const pMmd = new Vector3(0.5, 1, -2);
    const viaMmd = mmdToThreeVector(pMmd.clone().applyQuaternion(qMmd));
    const viaThree = mmdToThreeVector(pMmd.clone()).applyQuaternion(mmdToThreeQuaternion(qMmd.clone()));
    expect(viaThree.distanceTo(viaMmd)).toBeLessThan(1e-9);
  });
});

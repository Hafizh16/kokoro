import { Box3, Vector3, type Object3D, type SkinnedMesh } from 'three';
import type { BoneMap } from '../rig/nameMap';
import type { Framing } from './CameraRig';

const v = new Vector3();

function boneY(mesh: SkinnedMesh, index: number | undefined): number | null {
  if (index === undefined) return null;
  const bone = mesh.skeleton.bones[index];
  if (!bone) return null;
  bone.getWorldPosition(v);
  return v.y;
}

/**
 * Measures the posed character (call after the first rig commit) in world units.
 * Height comes from the skinned bounds, so it includes hair and hats; the eye line
 * and knees come from bones, with proportional fallbacks for unusual rigs.
 */
export function measureFraming(root: Object3D, mesh: SkinnedMesh, bones: BoneMap): Framing {
  root.updateMatrixWorld(true);
  const box = new Box3();
  mesh.computeBoundingBox();
  box.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld);
  if (box.isEmpty()) box.setFromObject(root);
  const floor = Number.isFinite(box.min.y) ? box.min.y : 0;
  const height = Number.isFinite(box.max.y) && box.max.y > floor ? box.max.y : floor + 20;
  const h = height - floor;

  const eyes = [boneY(mesh, bones.indices.eyeL), boneY(mesh, bones.indices.eyeR)].filter((y): y is number => y !== null);
  const head = boneY(mesh, bones.indices.head);
  const faceY = eyes.length > 0 ? eyes.reduce((s, y) => s + y, 0) / eyes.length : head !== null ? head + (height - head) * 0.35 : floor + h * 0.9;

  const knees = [boneY(mesh, bones.indices.kneeL), boneY(mesh, bones.indices.kneeR)].filter((y): y is number => y !== null);
  const kneeY = knees.length > 0 ? Math.min(...knees) : floor + h * 0.28;

  const center = new Vector3();
  box.getCenter(center);
  return { height, floor, faceY, kneeY, centerX: center.x, centerZ: center.z };
}

/** Between the eyes (world space, current pose), falling back to the face line above the head bone. */
export function eyeCenter(mesh: SkinnedMesh, bones: BoneMap, framing: Framing): Vector3 {
  const out = new Vector3();
  let n = 0;
  for (const index of [bones.indices.eyeL, bones.indices.eyeR]) {
    const bone = index === undefined ? undefined : mesh.skeleton.bones[index];
    if (!bone) continue;
    out.add(bone.getWorldPosition(v));
    n++;
  }
  if (n > 0) return out.divideScalar(n);
  const head = bones.indices.head === undefined ? undefined : mesh.skeleton.bones[bones.indices.head];
  if (head) {
    head.getWorldPosition(out);
    out.y = framing.faceY;
    return out;
  }
  return out.set(framing.centerX, framing.faceY, framing.centerZ);
}

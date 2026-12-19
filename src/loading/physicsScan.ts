import { parsePmxSectionInventory } from '@yohawing/three-mmd-loader/parser';

export interface PhysicsSummary {
  readonly rigidBodies: number;
  /** Bodies simulated by physics (modes 1 and 2), not just following bones. */
  readonly dynamicBodies: number;
  readonly joints: number;
}

export interface RigidBodyRecord {
  readonly boneIndex: number;
  readonly mode: number;
  /** Byte offset of the mode field, for tests that edit it. */
  readonly modeOffset: number;
}

/**
 * Reads just the PMX rigid-body table, so we know before the full load whether a model
 * needs Bullet (DESIGN §7.10). Returns null for PMD or anything it cannot read.
 */
export function readRigidBodies(bytes: Uint8Array): { bodies: RigidBodyRecord[]; joints: number } | null {
  let inventory;
  try {
    inventory = parsePmxSectionInventory(bytes);
  } catch {
    return null;
  }
  const section = inventory.sections.find((s) => s.name === 'rigidBodies');
  if (!section) return { bodies: [], joints: inventory.counts.joints };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boneSize = inventory.header.indexSizes.bone;
  const end = Math.min(bytes.byteLength, section.offset + section.byteLength);
  // The range starts after the section's count field.
  const bodies = walk(view, section.offset, end, section.count, boneSize);
  return bodies ? { bodies, joints: inventory.counts.joints } : null;
}

function walk(view: DataView, start: number, end: number, count: number, boneSize: number): RigidBodyRecord[] | null {
  const bodies: RigidBodyRecord[] = [];
  let o = start;
  const text = (): boolean => {
    if (o + 4 > end) return false;
    const n = view.getInt32(o, true);
    if (n < 0 || o + 4 + n > end) return false;
    o += 4 + n;
    return true;
  };
  for (let i = 0; i < count; i++) {
    if (!text() || !text()) return null;
    if (o + boneSize + 61 > end) return null;
    const boneIndex = boneSize === 1 ? view.getInt8(o) : boneSize === 2 ? view.getInt16(o, true) : view.getInt32(o, true);
    o += boneSize;
    // group u8, mask u16, shape u8, size/position/rotation 36, mass…friction 20.
    o += 1 + 2 + 1 + 36 + 20;
    const mode = view.getUint8(o);
    if (mode > 2) return null;
    bodies.push({ boneIndex, mode, modeOffset: o });
    o += 1;
  }
  return o === end ? bodies : null;
}

export function summarizePhysics(bytes: Uint8Array): PhysicsSummary | null {
  const table = readRigidBodies(bytes);
  if (!table) return null;
  return {
    rigidBodies: table.bodies.length,
    dynamicBodies: table.bodies.filter((b) => b.mode !== 0).length,
    joints: table.joints,
  };
}

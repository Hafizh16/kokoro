import { parsePmdSectionInventory, parsePmxSectionInventory } from '@yohawing/three-mmd-loader/parser';
import type { MorphChannel } from '../rig/nameMap';

/** The editor panel a morph was filed under: PMX/PMD both store 0 system … 4 other. */
export type MorphPanel = 'system' | 'brow' | 'eye' | 'mouth' | 'other';

export interface MorphPanelRecord {
  readonly name: string;
  readonly panel: MorphPanel;
}

const PANELS: readonly MorphPanel[] = ['system', 'brow', 'eye', 'mouth', 'other'];

/**
 * Reads each morph's name and panel straight from the model file (DESIGN §7.9): the
 * loader keeps names and types but drops the panel byte, and the panel is how the
 * author grouped them. Returns null when the table can't be read.
 */
export function readMorphPanels(bytes: Uint8Array, format: 'pmx' | 'pmd'): MorphPanelRecord[] | null {
  try {
    return format === 'pmx' ? readPmx(bytes) : readPmd(bytes);
  } catch {
    return null;
  }
}

function readPmx(bytes: Uint8Array): MorphPanelRecord[] | null {
  const inventory = parsePmxSectionInventory(bytes);
  const section = inventory.sections.find((s) => s.name === 'morphs');
  if (!section) return [];
  const sizes = inventory.header.indexSizes;
  const decoder = new TextDecoder(inventory.header.encoding === 'utf-8' ? 'utf-8' : 'utf-16le');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(bytes.byteLength, section.offset + section.byteLength);
  let o = section.offset;
  const text = (): string | null => {
    if (o + 4 > end) return null;
    const n = view.getInt32(o, true);
    if (n < 0 || o + 4 + n > end) return null;
    const s = decoder.decode(bytes.subarray(o + 4, o + 4 + n));
    o += 4 + n;
    return s;
  };
  const records: MorphPanelRecord[] = [];
  for (let i = 0; i < section.count; i++) {
    const name = text();
    if (name === null || text() === null || o + 6 > end) return null;
    const panel = PANELS[view.getUint8(o)] ?? 'other';
    const type = view.getUint8(o + 1);
    const count = view.getInt32(o + 2, true);
    o += 6;
    const size = pmxOffsetSize(type, sizes);
    if (size === null || count < 0 || o + count * size > end) return null;
    o += count * size;
    records.push({ name, panel });
  }
  return o === end ? records : null;
}

function pmxOffsetSize(type: number, s: { vertex: number; bone: number; morph: number; material: number; rigidBody: number }): number | null {
  switch (type) {
    case 0: // group
    case 9: // flip
      return s.morph + 4;
    case 1: // vertex
      return s.vertex + 12;
    case 2: // bone: translation, quaternion
      return s.bone + 28;
    case 3: // uv
    case 4: // additional uv 1–4
    case 5:
    case 6:
    case 7:
      return s.vertex + 16;
    case 8: // material
      return s.material + 113;
    case 10: // impulse
      return s.rigidBody + 25;
    default:
      return null;
  }
}

function readPmd(bytes: Uint8Array): MorphPanelRecord[] | null {
  const inventory = parsePmdSectionInventory(bytes);
  const section = inventory.sections.find((s) => s.name === 'morphs');
  if (!section) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('shift_jis');
  const end = Math.min(bytes.byteLength, section.offset + section.byteLength);
  let o = section.offset;
  const records: MorphPanelRecord[] = [];
  for (let i = 0; i < section.count; i++) {
    if (o + 25 > end) return null;
    const raw = bytes.subarray(o, o + 20);
    const zero = raw.indexOf(0);
    const name = decoder.decode(zero >= 0 ? raw.subarray(0, zero) : raw);
    const count = view.getUint32(o + 20, true);
    const panel = PANELS[view.getUint8(o + 24)] ?? 'other';
    o += 25 + count * 16;
    if (o > end) return null;
    records.push({ name, panel });
  }
  return o === end ? records : null;
}

/**
 * Lines the file's panels up with the loader's morph list: by index when the names
 * agree (PMX), else by name (PMD lists its base morph, which the loader may drop).
 */
export function alignPanels(records: readonly MorphPanelRecord[] | null, morphs: readonly { readonly name: string }[]): (MorphPanel | null)[] {
  if (!records) return morphs.map(() => null);
  const sameOrder = records.length === morphs.length && morphs.every((m, i) => records[i]?.name === m.name);
  if (sameOrder) return records.map((r) => r.panel);
  const byName = new Map<string, MorphPanel>();
  for (const r of records) if (!byName.has(r.name)) byName.set(r.name, r.panel);
  return morphs.map((m) => byName.get(m.name) ?? null);
}

/** Where a recognized channel belongs, for models whose panel bytes we couldn't use. */
export const CHANNEL_PANEL: Readonly<Record<MorphChannel, MorphPanel>> = {
  blink: 'eye',
  blinkL: 'eye',
  blinkR: 'eye',
  winkL: 'eye',
  winkR: 'eye',
  smileEyes: 'eye',
  surprisedEyes: 'eye',
  halfEyes: 'eye',
  a: 'mouth',
  i: 'mouth',
  u: 'mouth',
  e: 'mouth',
  o: 'mouth',
  n: 'mouth',
  mouthSmile: 'mouth',
  mouthOmega: 'mouth',
  mouthFrown: 'mouth',
  tongue: 'mouth',
  browUp: 'brow',
  browDown: 'brow',
  browTroubled: 'brow',
  browSerious: 'brow',
  browSmile: 'brow',
  browAngry: 'brow',
  blush: 'other',
  tears: 'other',
};

/**
 * Final panel per morph: the file's own when it's a real group, else the channel the
 * name matched, else "other". A "system" panel in the file is treated as unknown.
 */
export function resolvePanels(
  filePanels: readonly (MorphPanel | null)[],
  channels: Partial<Record<MorphChannel, number>>,
  count: number,
): MorphPanel[] {
  const byChannel = new Map<number, MorphPanel>();
  for (const [channel, index] of Object.entries(channels) as [MorphChannel, number][]) byChannel.set(index, CHANNEL_PANEL[channel]);
  const out: MorphPanel[] = [];
  for (let i = 0; i < count; i++) {
    const file = filePanels[i] ?? null;
    out.push(file && file !== 'system' ? file : (byChannel.get(i) ?? 'other'));
  }
  return out;
}

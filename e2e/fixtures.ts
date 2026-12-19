import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { buildZip } from '../tests/helpers/zipWriter';

/**
 * Upload payloads for the e2e suite. The real model never leaves private-models/:
 * these fixtures repack it in memory, and nothing is written to disk.
 */

export interface Payload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

const PRIVATE_ZIP = fileURLToPath(new URL('../private-models/aigis_p3r_v1_7.zip', import.meta.url));

export const hasPrivateModel = existsSync(PRIVATE_ZIP);

export function privateZip(): Payload {
  return { name: 'aigis_p3r_v1_7.zip', mimeType: 'application/zip', buffer: readFileSync(PRIVATE_ZIP) };
}

function privateEntries(): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(readFileSync(PRIVATE_ZIP)));
}

function zipPayload(name: string, bytes: Uint8Array): Payload {
  return { name, mimeType: 'application/zip', buffer: Buffer.from(bytes) };
}

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
// アイギス/モデル.pmx and アイギス/テクスチャ/ in Shift-JIS.
const SJIS_MODEL = [131, 65, 131, 67, 131, 77, 131, 88, 47, 131, 130, 131, 102, 131, 139, 46, 112, 109, 120];
const SJIS_TEX_DIR = [131, 65, 131, 67, 131, 77, 131, 88, 47, 131, 101, 131, 78, 131, 88, 131, 96, 131, 131, 47];

/**
 * The real model repacked the way Japanese zips arrive: Shift-JIS names without the
 * UTF-8 flag, the model renamed, and textures moved to another folder in upper
 * case, so every texture reference in the PMX (`tex\…png`) is wrong.
 */
export function shiftJisRepack(): Payload {
  const entries = privateEntries();
  const files = [];
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith('/')) continue;
    if (path.endsWith('.pmx')) files.push({ name: SJIS_MODEL, data });
    else if (path.startsWith('tex/')) files.push({ name: [...SJIS_TEX_DIR, ...ascii(path.slice(4).toUpperCase())], data });
    else files.push({ name: path, data });
  }
  return zipPayload('aigis-sjis.zip', buildZip(files));
}

/** Two models in one zip, sharing textures: the picker must ask. */
export function twoModels(): Payload {
  const entries = privateEntries();
  const files = [];
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith('/')) continue;
    files.push({ name: path, data });
    if (path.endsWith('.pmx')) files.push({ name: 'Aigis (P3R) V1.7 casual.pmx', data });
  }
  return zipPayload('aigis-two.zip', buildZip(files));
}

export function rarPayload(): Payload {
  return { name: 'model.rar', mimeType: 'application/vnd.rar', buffer: Buffer.from('Rar!\x1a\x07\x01\x00 not really a rar', 'latin1') };
}

export function motionOnly(): Payload {
  const header = Buffer.alloc(80);
  header.write('Vocaloid Motion Data 0002', 0, 'latin1');
  return { name: 'dance.vmd', mimeType: 'application/octet-stream', buffer: header };
}

export function noModelZip(): Payload {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return zipPayload('textures-only.zip', buildZip([
    { name: 'tex/a.png', data: png },
    { name: 'tex/b.png', data: png },
    { name: 'readme.txt', data: 'hello' },
  ]));
}

export function encryptedZip(): Payload {
  return zipPayload('locked.zip', buildZip([{ name: 'model.pmx', data: 'PMX secret', encrypted: true }]));
}

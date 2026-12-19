/** File-type detection by magic bytes. Extensions in MMD archives are not trustworthy. */

export type SniffedKind =
  | 'zip'
  | 'rar'
  | '7z'
  | 'gzip'
  | 'pmx'
  | 'pmd'
  | 'vmd'
  | 'png'
  | 'jpeg'
  | 'bmp'
  | 'gif'
  | 'webp'
  | 'dds'
  | 'unknown';

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((b, i) => bytes[offset + i] === b);
}

function ascii(text: string): number[] {
  return Array.from(text, (c) => c.charCodeAt(0));
}

const VMD_MAGIC = ascii('Vocaloid Motion Data');

export function sniffBytes(head: Uint8Array): SniffedKind {
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (startsWith(head, ascii('Rar!\x1a\x07'))) return 'rar';
  if (startsWith(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z';
  if (startsWith(head, [0x1f, 0x8b])) return 'gzip';
  if (startsWith(head, ascii('PMX '))) return 'pmx';
  if (startsWith(head, ascii('Pmd'))) return 'pmd';
  if (startsWith(head, VMD_MAGIC)) return 'vmd';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(head, ascii('BM'))) return 'bmp';
  if (startsWith(head, ascii('GIF8'))) return 'gif';
  if (startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8)) return 'webp';
  if (startsWith(head, ascii('DDS '))) return 'dds';
  return 'unknown';
}

const MIME: Partial<Record<SniffedKind, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  bmp: 'image/bmp',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function imageMimeType(kind: SniffedKind): string | undefined {
  return MIME[kind];
}

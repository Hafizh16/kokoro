import { inflateSync } from 'fflate';

/**
 * Minimal zip reader that exposes what high-level unzip APIs hide: the raw name
 * bytes, the UTF-8 flag and the Unicode Path extra field. Name decoding happens in
 * filenameEncoding.ts. Supports stored and deflated entries, data descriptors and
 * ZIP64.
 */

export interface ZipEntryRecord {
  readonly index: number;
  readonly nameBytes: Uint8Array;
  readonly utf8Flag: boolean;
  readonly unicodePath: string | undefined;
  readonly method: number;
  readonly encrypted: boolean;
  readonly isDirectory: boolean;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

export class ZipMethodError extends Error {
  readonly method: number;
  constructor(method: number) {
    super(`Unsupported zip compression method ${method}`);
    this.name = 'ZipMethodError';
    this.method = method;
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

function u64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError('ZIP64 value out of range');
  return Number(value);
}

function findEndOfCentralDirectory(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 22 - U16_MAX);
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) return i;
  }
  throw new ZipFormatError('End of central directory not found');
}

const utf8 = new TextDecoder('utf-8');

export function readZipDirectory(bytes: Uint8Array): ZipEntryRecord[] {
  if (bytes.byteLength < 22) throw new ZipFormatError('File too small to be a zip');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);

  let entryCount = view.getUint16(eocd + 10, true);
  let centralOffset = view.getUint32(eocd + 16, true);

  if (entryCount === U16_MAX || centralOffset === U32_MAX) {
    const locator = eocd - 20;
    if (locator < 0 || view.getUint32(locator, true) !== SIG_ZIP64_LOCATOR) {
      throw new ZipFormatError('ZIP64 locator missing');
    }
    const zip64Eocd = u64(view, locator + 8);
    if (zip64Eocd + 56 > view.byteLength || view.getUint32(zip64Eocd, true) !== SIG_ZIP64_EOCD) {
      throw new ZipFormatError('ZIP64 end of central directory missing');
    }
    entryCount = u64(view, zip64Eocd + 32);
    centralOffset = u64(view, zip64Eocd + 48);
  }

  const entries: ZipEntryRecord[] = [];
  let p = centralOffset;
  for (let index = 0; index < entryCount; index++) {
    if (p + 46 > view.byteLength || view.getUint32(p, true) !== SIG_CENTRAL) {
      throw new ZipFormatError(`Central directory entry ${index} is truncated`);
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    let compressedSize = view.getUint32(p + 20, true);
    let uncompressedSize = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    let localHeaderOffset = view.getUint32(p + 42, true);
    const nameStart = p + 46;
    if (nameStart + nameLength + extraLength > view.byteLength) {
      throw new ZipFormatError(`Central directory entry ${index} is truncated`);
    }
    const nameBytes = bytes.slice(nameStart, nameStart + nameLength);

    let unicodePath: string | undefined;
    let e = nameStart + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = view.getUint16(e, true);
      const size = view.getUint16(e + 2, true);
      const data = e + 4;
      if (data + size > extraEnd) break;
      if (id === 0x0001) {
        let q = data;
        if (uncompressedSize === U32_MAX && q + 8 <= data + size) {
          uncompressedSize = u64(view, q);
          q += 8;
        }
        if (compressedSize === U32_MAX && q + 8 <= data + size) {
          compressedSize = u64(view, q);
          q += 8;
        }
        if (localHeaderOffset === U32_MAX && q + 8 <= data + size) {
          localHeaderOffset = u64(view, q);
        }
      } else if (id === 0x7075 && size >= 5 && view.getUint8(data) === 1) {
        unicodePath = utf8.decode(bytes.subarray(data + 5, data + size));
      }
      e = data + size;
    }

    const lastByte = nameBytes[nameBytes.length - 1];
    entries.push({
      index,
      nameBytes,
      utf8Flag: (flags & 0x0800) !== 0,
      unicodePath,
      method,
      encrypted: (flags & 0x0001) !== 0 || method === 99,
      isDirectory: lastByte === 0x2f || lastByte === 0x5c,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    p = extraEnd + commentLength;
  }
  return entries;
}

/** Decompresses one entry. Throws ZipFormatError or ZipMethodError. */
export function readZipEntryData(bytes: Uint8Array, entry: ZipEntryRecord): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localHeaderOffset;
  if (local + 30 > view.byteLength || view.getUint32(local, true) !== SIG_LOCAL) {
    throw new ZipFormatError('Local file header missing');
  }
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const end = start + entry.compressedSize;
  if (end > view.byteLength) throw new ZipFormatError('Entry data is truncated');
  const data = bytes.subarray(start, end);
  if (entry.method === 0) return data.slice();
  if (entry.method === 8) {
    try {
      return inflateSync(data, { out: new Uint8Array(entry.uncompressedSize) });
    } catch (error) {
      throw new ZipFormatError(`Inflate failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new ZipMethodError(entry.method);
}

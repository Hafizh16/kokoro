import { deflateSync } from 'fflate';

/**
 * Test-only zip writer with full control over what real-world archivers get wrong:
 * raw (non-UTF-8) name bytes, the UTF-8 flag, Unicode Path extra fields, the
 * encryption bit, compression methods and ZIP64 records.
 */
export interface ZipFileSpec {
  /** A string is written as UTF-8 bytes; pass bytes for legacy encodings. */
  name: string | Uint8Array | readonly number[];
  data?: Uint8Array | string;
  utf8Flag?: boolean;
  method?: 0 | 8 | 14;
  unicodePath?: string;
  encrypted?: boolean;
}

export interface ZipOptions {
  zip64?: boolean;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

function toBytes(value: string | Uint8Array | readonly number[]): Uint8Array {
  if (typeof value === 'string') return enc.encode(value);
  return value instanceof Uint8Array ? value : Uint8Array.from(value);
}

class ByteSink {
  private chunks: Uint8Array[] = [];
  length = 0;
  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }
  fields(spec: readonly [number, 2 | 4 | 8][]): void {
    const size = spec.reduce((s, [, n]) => s + n, 0);
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    let o = 0;
    for (const [value, n] of spec) {
      if (n === 2) view.setUint16(o, value, true);
      else if (n === 4) view.setUint32(o, value >>> 0, true);
      else view.setBigUint64(o, BigInt(value), true);
      o += n;
    }
    this.push(out);
  }
  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

export function buildZip(files: readonly ZipFileSpec[], options: ZipOptions = {}): Uint8Array {
  const sink = new ByteSink();
  const central = new ByteSink();

  for (const file of files) {
    const name = toBytes(file.name);
    const raw = toBytes(file.data ?? '');
    const method = file.method ?? 8;
    const body = method === 8 ? deflateSync(raw) : raw;
    const crc = crc32(raw);
    let flags = 0;
    if (file.utf8Flag) flags |= 0x0800;
    if (file.encrypted) flags |= 0x0001;

    let extra = new Uint8Array(0);
    if (file.unicodePath !== undefined) {
      const path = enc.encode(file.unicodePath);
      extra = new Uint8Array(4 + 5 + path.length);
      const v = new DataView(extra.buffer);
      v.setUint16(0, 0x7075, true);
      v.setUint16(2, 5 + path.length, true);
      v.setUint8(4, 1);
      v.setUint32(5, crc32(name), true);
      extra.set(path, 9);
    }

    const offset = sink.length;
    sink.fields([
      [0x04034b50, 4], [20, 2], [flags, 2], [method, 2], [0, 2], [0, 2],
      [crc, 4], [body.length, 4], [raw.length, 4], [name.length, 2], [extra.length, 2],
    ]);
    sink.push(name);
    sink.push(extra);
    sink.push(body);

    let centralExtra = extra;
    let localOffsetField = offset;
    if (options.zip64) {
      const z = new Uint8Array(4 + 8);
      const v = new DataView(z.buffer);
      v.setUint16(0, 0x0001, true);
      v.setUint16(2, 8, true);
      v.setBigUint64(4, BigInt(offset), true);
      centralExtra = new Uint8Array(extra.length + z.length);
      centralExtra.set(extra, 0);
      centralExtra.set(z, extra.length);
      localOffsetField = 0xffffffff;
    }
    central.fields([
      [0x02014b50, 4], [20, 2], [20, 2], [flags, 2], [method, 2], [0, 2], [0, 2],
      [crc, 4], [body.length, 4], [raw.length, 4], [name.length, 2], [centralExtra.length, 2],
      [0, 2], [0, 2], [0, 2], [0, 4], [localOffsetField, 4],
    ]);
    central.push(name);
    central.push(centralExtra);
  }

  const centralOffset = sink.length;
  const centralBytes = central.concat();
  sink.push(centralBytes);

  if (options.zip64) {
    const zip64Offset = sink.length;
    sink.fields([
      [0x06064b50, 4], [44, 8], [45, 2], [45, 2], [0, 4], [0, 4],
      [files.length, 8], [files.length, 8], [centralBytes.length, 8], [centralOffset, 8],
    ]);
    sink.fields([[0x07064b50, 4], [0, 4], [zip64Offset, 8], [1, 4]]);
    sink.fields([[0x06054b50, 4], [0, 2], [0, 2], [0xffff, 2], [0xffff, 2], [0xffffffff, 4], [0xffffffff, 4], [0, 2]]);
  } else {
    sink.fields([
      [0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2],
      [centralBytes.length, 4], [centralOffset, 4], [0, 2],
    ]);
  }
  return sink.concat();
}

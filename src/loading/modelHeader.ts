/**
 * Cheap PMX/PMD header reader: name, comment, vertex count and (PMX) the texture
 * table. Used for the model picker, progress totals and missing-texture reports,
 * without running the full loader.
 */

export interface ModelHeader {
  readonly format: 'pmx' | 'pmd';
  readonly version: number;
  readonly name: string;
  readonly englishName: string;
  readonly comment: string;
  readonly englishComment: string;
  readonly vertexCount: number;
  /** PMX texture table, as written in the file. Empty for PMD. */
  readonly textures: readonly string[];
}

export class ModelHeaderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelHeaderError';
  }
}

class Reader {
  private readonly view: DataView;
  offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  need(n: number): void {
    if (n < 0 || this.offset + n > this.bytes.byteLength) {
      throw new ModelHeaderError(`Unexpected end of file at byte ${this.offset}`);
    }
  }
  u8(): number {
    this.need(1);
    return this.view.getUint8(this.offset++);
  }
  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }
  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }
  skip(n: number): void {
    this.need(n);
    this.offset += n;
  }
  slice(n: number): Uint8Array {
    this.need(n);
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }
}

const utf16 = new TextDecoder('utf-16le');
const utf8 = new TextDecoder('utf-8');

function shiftJis(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  const used = end < 0 ? bytes : bytes.subarray(0, end);
  try {
    return new TextDecoder('shift_jis').decode(used);
  } catch {
    return utf8.decode(used);
  }
}

function readPmx(r: Reader): ModelHeader {
  r.skip(4); // "PMX "
  const version = r.f32();
  const globalCount = r.u8();
  if (globalCount < 8) throw new ModelHeaderError(`PMX header lists ${globalCount} globals, expected 8`);
  const globals = Array.from(r.slice(globalCount));
  const [encoding, additionalUv, vertexIndexSize, textureIndexSize] = globals as [number, number, number, number];
  const boneIndexSize = globals[5] ?? 0;
  if (![1, 2, 4].includes(vertexIndexSize) || ![1, 2, 4].includes(boneIndexSize) || ![1, 2, 4].includes(textureIndexSize)) {
    throw new ModelHeaderError('PMX index sizes are invalid');
  }
  const decoder = encoding === 0 ? utf16 : utf8;
  const text = (): string => {
    const length = r.i32();
    return decoder.decode(r.slice(length));
  };
  const name = text();
  const englishName = text();
  const comment = text();
  const englishComment = text();
  const vertexCount = r.i32();
  if (vertexCount < 0) throw new ModelHeaderError('Negative vertex count');

  // Skip vertices to reach faces and the texture table.
  for (let i = 0; i < vertexCount; i++) {
    r.skip(32 + additionalUv * 16);
    const weightType = r.u8();
    switch (weightType) {
      case 0: r.skip(boneIndexSize); break;
      case 1: r.skip(boneIndexSize * 2 + 4); break;
      case 2:
      case 4: r.skip(boneIndexSize * 4 + 16); break;
      case 3: r.skip(boneIndexSize * 2 + 4 + 36); break;
      default: throw new ModelHeaderError(`Unknown vertex weight type ${weightType}`);
    }
    r.skip(4); // edge scale
  }
  const indexCount = r.i32();
  r.skip(indexCount * vertexIndexSize);
  const textureCount = r.i32();
  const textures: string[] = [];
  for (let i = 0; i < textureCount; i++) textures.push(text());

  return { format: 'pmx', version, name, englishName, comment, englishComment, vertexCount, textures };
}

function readPmd(r: Reader): ModelHeader {
  r.skip(3); // "Pmd"
  const version = r.f32();
  const name = shiftJis(r.slice(20));
  const comment = shiftJis(r.slice(256));
  const vertexCount = r.u32();
  return { format: 'pmd', version, name, englishName: '', comment, englishComment: '', vertexCount, textures: [] };
}

export function readModelHeader(bytes: Uint8Array): ModelHeader {
  const r = new Reader(bytes);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic === 'PMX ') return readPmx(r);
  if (magic.startsWith('Pmd')) return readPmd(r);
  throw new ModelHeaderError('Not a PMX or PMD file');
}

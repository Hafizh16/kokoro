/** Test-only writers for minimal PMX and PMD headers (enough for the header reader). */

export interface PmxSpec {
  encoding?: 'utf16' | 'utf8';
  additionalUv?: number;
  name?: string;
  englishName?: string;
  comment?: string;
  englishComment?: string;
  /** Weight type per vertex: 0 BDEF1, 1 BDEF2, 2 BDEF4, 3 SDEF, 4 QDEF. */
  weights?: number[];
  textures?: string[];
  vertexIndexSize?: 1 | 2 | 4;
  boneIndexSize?: 1 | 2 | 4;
}

class Out {
  private parts: number[] = [];
  bytes(values: ArrayLike<number>): void {
    for (let i = 0; i < values.length; i++) this.parts.push(values[i]!);
  }
  u8(v: number): void {
    this.parts.push(v & 0xff);
  }
  i32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v, true);
    this.bytes(b);
  }
  f32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    this.bytes(b);
  }
  zeros(n: number): void {
    for (let i = 0; i < n; i++) this.parts.push(0);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = c >> 8;
  }
  return out;
}

export function buildPmxHeader(spec: PmxSpec = {}): Uint8Array {
  const o = new Out();
  const encoding = spec.encoding ?? 'utf16';
  const vertexIndexSize = spec.vertexIndexSize ?? 2;
  const boneIndexSize = spec.boneIndexSize ?? 2;
  const addUv = spec.additionalUv ?? 0;
  const text = (s: string): void => {
    const b = encoding === 'utf16' ? utf16le(s) : new TextEncoder().encode(s);
    o.i32(b.length);
    o.bytes(b);
  };
  o.bytes([0x50, 0x4d, 0x58, 0x20]);
  o.f32(2.0);
  o.u8(8);
  o.bytes([encoding === 'utf16' ? 0 : 1, addUv, vertexIndexSize, 1, 1, boneIndexSize, 1, 1]);
  text(spec.name ?? 'テストモデル');
  text(spec.englishName ?? 'Test model');
  text(spec.comment ?? 'Credits: tester');
  text(spec.englishComment ?? '');
  const weights = spec.weights ?? [0, 0, 0];
  o.i32(weights.length);
  for (const w of weights) {
    o.zeros(32 + addUv * 16);
    o.u8(w);
    const boneBytes = { 0: 1, 1: 2, 2: 4, 3: 2, 4: 4 }[w] ?? 1;
    o.zeros(boneBytes * boneIndexSize);
    if (w === 1) o.f32(1);
    if (w === 2 || w === 4) o.zeros(16);
    if (w === 3) o.zeros(4 + 36);
    o.f32(1); // edge scale
  }
  o.i32(3);
  o.zeros(3 * vertexIndexSize);
  const textures = spec.textures ?? ['tex\\face.png'];
  o.i32(textures.length);
  for (const t of textures) text(t);
  o.i32(0); // materials (the header reader stops before this)
  return o.done();
}

export function buildPmdHeader(nameSjis: readonly number[], vertexCount = 7): Uint8Array {
  const o = new Out();
  o.bytes([0x50, 0x6d, 0x64]);
  o.f32(1.0);
  const name = new Uint8Array(20);
  name.set(nameSjis.slice(0, 20));
  o.bytes(name);
  o.zeros(256);
  o.i32(vertexCount);
  return o.done();
}

export interface MorphSpec {
  name: string;
  /** 0 system, 1 eyebrow, 2 eye, 3 mouth, 4 other. */
  panel: number;
  /** PMX type: 0 group, 1 vertex, 2 bone, 3 uv, 8 material, 9 flip, 10 impulse. */
  type?: number;
  offsets?: number;
}

/** A complete PMX with no geometry or bones, only morphs (index sizes 1 throughout). */
export function buildPmxWithMorphs(morphs: readonly MorphSpec[]): Uint8Array {
  const o = new Out();
  const text = (s: string): void => {
    const b = utf16le(s);
    o.i32(b.length);
    o.bytes(b);
  };
  o.bytes([0x50, 0x4d, 0x58, 0x20]);
  o.f32(2.0);
  o.u8(8);
  o.bytes([0, 0, 1, 1, 1, 1, 1, 1]);
  for (const s of ['m', 'm', '', '']) text(s);
  o.i32(0); // vertices
  o.i32(0); // face indices
  o.i32(0); // textures
  o.i32(0); // materials
  o.i32(0); // bones
  o.i32(morphs.length);
  const size: Record<number, number> = { 0: 5, 1: 13, 2: 29, 3: 17, 8: 114, 9: 5, 10: 26 };
  for (const m of morphs) {
    text(m.name);
    text('');
    o.u8(m.panel);
    const type = m.type ?? 1;
    o.u8(type);
    const count = m.offsets ?? 2;
    o.i32(count);
    o.zeros(count * (size[type] ?? 13));
  }
  o.i32(0); // display frames
  o.i32(0); // rigid bodies
  o.i32(0); // joints
  return o.done();
}

/** A complete PMD with no geometry or bones, only skins (morphs) by Shift-JIS name bytes. */
export function buildPmdWithMorphs(morphs: readonly { nameSjis: readonly number[]; panel: number; offsets?: number }[]): Uint8Array {
  const o = new Out();
  const u16 = (v: number): void => {
    o.bytes([v & 0xff, (v >> 8) & 0xff]);
  };
  o.bytes([0x50, 0x6d, 0x64]);
  o.f32(1.0);
  o.zeros(20 + 256);
  o.i32(0); // vertices
  o.i32(0); // face indices
  o.i32(0); // materials
  u16(0); // bones
  u16(0); // IK
  u16(morphs.length);
  for (const m of morphs) {
    const name = new Uint8Array(20);
    name.set(m.nameSjis.slice(0, 20));
    o.bytes(name);
    const count = m.offsets ?? 1;
    o.i32(count);
    o.u8(m.panel);
    o.zeros(count * 16);
  }
  o.u8(0); // morph display list
  o.u8(0); // bone display names
  o.i32(0); // bone display list
  return o.done();
}

import { describe, expect, it } from 'vitest';
import { ModelHeaderError, readModelHeader } from '../src/loading/modelHeader';
import { sniffBytes } from '../src/loading/sniff';
import { readImageSize } from '../src/loading/imageSize';
import { buildPmdHeader, buildPmxHeader } from './helpers/modelWriter';

describe('readModelHeader', () => {
  it('reads a UTF-16 PMX: names, comment, vertex count and texture table', () => {
    const header = readModelHeader(
      buildPmxHeader({ weights: [0, 1, 2, 3, 4], textures: ['tex\\顔.png', 'toon01.bmp'] }),
    );
    expect(header).toMatchObject({
      format: 'pmx',
      name: 'テストモデル',
      englishName: 'Test model',
      comment: 'Credits: tester',
      vertexCount: 5,
      textures: ['tex\\顔.png', 'toon01.bmp'],
    });
  });

  it('reads a UTF-8 PMX with additional UVs and wide indices', () => {
    const header = readModelHeader(
      buildPmxHeader({ encoding: 'utf8', additionalUv: 2, vertexIndexSize: 4, boneIndexSize: 4, name: 'ミク', weights: [2, 3] }),
    );
    expect(header.name).toBe('ミク');
    expect(header.vertexCount).toBe(2);
    expect(header.textures).toEqual(['tex\\face.png']);
  });

  it('reads a PMD with a Shift-JIS name', () => {
    // 初音ミク in Shift-JIS
    const header = readModelHeader(buildPmdHeader([0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e], 42));
    expect(header).toMatchObject({ format: 'pmd', name: '初音ミク', vertexCount: 42, textures: [] });
  });

  it('throws ModelHeaderError on truncated files', () => {
    const full = buildPmxHeader({ weights: [0, 0, 0, 0] });
    expect(() => readModelHeader(full.subarray(0, full.length - 30))).toThrow(ModelHeaderError);
    expect(() => readModelHeader(new Uint8Array([1, 2, 3, 4]))).toThrow(ModelHeaderError);
  });
});

describe('sniffBytes', () => {
  const b = (...v: number[]) => Uint8Array.from(v);
  const s = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0));
  it('identifies archives, MMD files and images by magic bytes', () => {
    expect(sniffBytes(b(0x50, 0x4b, 0x03, 0x04))).toBe('zip');
    expect(sniffBytes(s('Rar!\x1a\x07\x01\x00'))).toBe('rar');
    expect(sniffBytes(b(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c))).toBe('7z');
    expect(sniffBytes(b(0x1f, 0x8b, 8))).toBe('gzip');
    expect(sniffBytes(s('PMX '))).toBe('pmx');
    expect(sniffBytes(s('Pmd'))).toBe('pmd');
    expect(sniffBytes(s('Vocaloid Motion Data 0002'))).toBe('vmd');
    expect(sniffBytes(b(0x89, 0x50, 0x4e, 0x47))).toBe('png');
    expect(sniffBytes(s('BM'))).toBe('bmp');
    expect(sniffBytes(s('hello'))).toBe('unknown');
  });
});

describe('readImageSize', () => {
  it('reads PNG, BMP, GIF, JPEG and TGA dimensions from headers', () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    new DataView(png.buffer).setUint32(16, 4096);
    new DataView(png.buffer).setUint32(20, 2048);
    expect(readImageSize(png)).toEqual({ width: 4096, height: 2048 });

    const bmp = new Uint8Array(26);
    bmp.set([0x42, 0x4d]);
    new DataView(bmp.buffer).setInt32(18, 256, true);
    new DataView(bmp.buffer).setInt32(22, -128, true); // top-down BMP
    expect(readImageSize(bmp)).toEqual({ width: 256, height: 128 });

    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x00, 0x20, 0x00]);
    expect(readImageSize(gif)).toEqual({ width: 64, height: 32 });

    // SOI, APP0 (length 16), SOF0 with height 300, width 500
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array<number>(14).fill(0),
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0xf4, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(readImageSize(jpeg)).toEqual({ width: 500, height: 300 });

    const tga = new Uint8Array(18);
    new DataView(tga.buffer).setUint16(12, 1024, true);
    new DataView(tga.buffer).setUint16(14, 512, true);
    expect(readImageSize(tga, 'tga')).toEqual({ width: 1024, height: 512 });
    expect(readImageSize(tga)).toBeNull();
  });
});

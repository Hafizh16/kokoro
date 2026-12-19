import { describe, expect, it } from 'vitest';
import { readZipDirectory, readZipEntryData, ZipFormatError, ZipMethodError } from '../src/loading/zip/zipReader';
import { buildZip } from './helpers/zipWriter';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('readZipDirectory / readZipEntryData', () => {
  it('reads stored and deflated entries', () => {
    const big = 'MMD '.repeat(5000);
    const zip = buildZip([
      { name: 'model/a.txt', data: 'stored body', method: 0 },
      { name: 'model/b.txt', data: big, method: 8 },
    ]);
    const entries = readZipDirectory(zip);
    expect(entries).toHaveLength(2);
    expect(entries[1]!.compressedSize).toBeLessThan(entries[1]!.uncompressedSize);
    expect(text(readZipEntryData(zip, entries[0]!))).toBe('stored body');
    expect(text(readZipEntryData(zip, entries[1]!))).toBe(big);
  });

  it('exposes raw name bytes, flags and the Unicode Path field', () => {
    const zip = buildZip([
      { name: [0x82, 0xa0, 0x2e, 0x70, 0x6e, 0x67], data: 'x' },
      { name: '顔.png', utf8Flag: true, data: 'y' },
      { name: '?.png', unicodePath: '髪.png', data: 'z' },
    ]);
    const [sjis, flagged, extra] = readZipDirectory(zip);
    expect(Array.from(sjis!.nameBytes)).toEqual([0x82, 0xa0, 0x2e, 0x70, 0x6e, 0x67]);
    expect(sjis!.utf8Flag).toBe(false);
    expect(flagged!.utf8Flag).toBe(true);
    expect(extra!.unicodePath).toBe('髪.png');
  });

  it('marks directories and encrypted entries', () => {
    const zip = buildZip([
      { name: 'folder/', data: '', method: 0 },
      { name: 'secret.pmx', data: 'x', encrypted: true },
    ]);
    const [dir, secret] = readZipDirectory(zip);
    expect(dir!.isDirectory).toBe(true);
    expect(secret!.encrypted).toBe(true);
  });

  it('reads ZIP64 archives', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'sixty-four' }, { name: 'b.txt', data: 'bits' }], { zip64: true });
    const entries = readZipDirectory(zip);
    expect(entries).toHaveLength(2);
    expect(text(readZipEntryData(zip, entries[1]!))).toBe('bits');
  });

  it('finds the directory behind a trailing archive comment', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'hi' }]);
    const comment = new TextEncoder().encode('made with love');
    const withComment = new Uint8Array(zip.length + comment.length);
    withComment.set(zip);
    withComment.set(comment, zip.length);
    new DataView(withComment.buffer).setUint16(zip.length - 2, comment.length, true);
    expect(readZipDirectory(withComment)).toHaveLength(1);
  });

  it('rejects truncated archives with ZipFormatError', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'hello world' }]);
    expect(() => readZipDirectory(zip.subarray(0, 20))).toThrow(ZipFormatError);
    expect(() => readZipDirectory(zip.subarray(10))).toThrow(ZipFormatError);
  });

  it('reports unsupported compression methods', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'lzma?', method: 14 }]);
    const [entry] = readZipDirectory(zip);
    expect(() => readZipEntryData(zip, entry!)).toThrow(ZipMethodError);
  });
});

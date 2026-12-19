import { describe, expect, it } from 'vitest';
import {
  decodeCp437,
  decodeZipName,
  detectArchiveEncoding,
  type RawZipName,
} from '../src/loading/filenameEncoding';
import { buildZip } from './helpers/zipWriter';
import { readZipDirectory } from '../src/loading/zip/zipReader';

// Byte fixtures produced with Python's codecs: "名前".encode("shift_jis") / .encode("gbk").
const SJIS = {
  mikuPmx: [0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e, 0x2f, 0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e, 0x2e, 0x70, 0x6d, 0x78],
  mikuFace: [0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e, 0x2f, 0x83, 0x65, 0x83, 0x4e, 0x83, 0x58, 0x83, 0x60, 0x83, 0x83, 0x2f, 0x8a, 0xe7, 0x2e, 0x70, 0x6e, 0x67],
  akariHair: [0x82, 0xa0, 0x82, 0xa9, 0x82, 0xe8, 0x2f, 0x82, 0xa9, 0x82, 0xdd, 0x2e, 0x62, 0x6d, 0x70],
  halfWidth: [0xc3, 0xb8, 0xbd, 0xc1, 0xac, 0x2f, 0xb6, 0xb5, 0x2e, 0x70, 0x6e, 0x67],
};
const GBK = {
  modelPmx: [0xc4, 0xa3, 0xd0, 0xcd, 0x2f, 0xb3, 0xf5, 0xd2, 0xf4, 0xce, 0xb4, 0xc0, 0xb4, 0x2e, 0x70, 0x6d, 0x78],
  face: [0xc4, 0xa3, 0xd0, 0xcd, 0x2f, 0xcc, 0xf9, 0xcd, 0xbc, 0x2f, 0xc1, 0xb3, 0x2e, 0x70, 0x6e, 0x67],
  hair: [0xcd, 0xb7, 0xb7, 0xa2, 0x2e, 0x70, 0x6e, 0x67],
};

const raw = (bytes: readonly number[], extra: Partial<RawZipName> = {}): RawZipName => ({
  bytes: Uint8Array.from(bytes),
  utf8Flag: false,
  ...extra,
});

function decodeAll(names: RawZipName[]): string[] {
  const decision = detectArchiveEncoding(names);
  return names.map((n) => decodeZipName(n, decision));
}

describe('detectArchiveEncoding', () => {
  it('returns ascii when no name needs a legacy decoder', () => {
    const decision = detectArchiveEncoding([raw([0x61, 0x2e, 0x70, 0x6d, 0x78])]);
    expect(decision).toEqual({ encoding: 'ascii', confident: true });
  });

  it('detects Shift-JIS names written without the UTF-8 flag', () => {
    const names = [raw(SJIS.mikuPmx), raw(SJIS.mikuFace), raw(SJIS.akariHair)];
    expect(detectArchiveEncoding(names).encoding).toBe('shift_jis');
    expect(decodeAll(names)).toEqual(['初音ミク/初音ミク.pmx', '初音ミク/テクスチャ/顔.png', 'あかり/かみ.bmp']);
  });

  it('detects GBK names (Chinese archives) even though the bytes are also valid Shift-JIS', () => {
    const names = [raw(GBK.modelPmx), raw(GBK.face), raw(GBK.hair)];
    expect(detectArchiveEncoding(names).encoding).toBe('gbk');
    expect(decodeAll(names)).toEqual(['模型/初音未来.pmx', '模型/贴图/脸.png', '头发.png']);
  });

  it('keeps a half-width katakana name in Shift-JIS when the archive also has ordinary Japanese names', () => {
    const names = [raw(SJIS.mikuPmx), raw(SJIS.halfWidth)];
    expect(detectArchiveEncoding(names).encoding).toBe('shift_jis');
    expect(decodeAll(names)[1]).toBe('ﾃｸｽﾁｬ/ｶｵ.png');
  });

  it('detects UTF-8 names that were written without the flag (common with macOS and 7-Zip)', () => {
    const names = [raw([...new TextEncoder().encode('アイギス/テクスチャ/顔.png')])];
    expect(detectArchiveEncoding(names).encoding).toBe('utf-8');
    expect(decodeAll(names)).toEqual(['アイギス/テクスチャ/顔.png']);
  });

  it('honours the UTF-8 flag and Unicode Path extra field per entry', () => {
    const flagged = raw([...new TextEncoder().encode('é/顔.png')], { utf8Flag: true });
    const withExtra = raw([0x3f, 0x2e, 0x70, 0x6e, 0x67], { unicodePath: '髪.png' });
    const legacy = raw(SJIS.akariHair);
    const names = [flagged, withExtra, legacy];
    expect(detectArchiveEncoding(names).encoding).toBe('shift_jis');
    expect(decodeAll(names)).toEqual(['é/顔.png', '髪.png', 'あかり/かみ.bmp']);
  });

  it('composes macOS-style decomposed (NFD) names to NFC', () => {
    const nfd = 'テクスチャ/がお.png'.normalize('NFD');
    const decoded = decodeAll([raw([...new TextEncoder().encode(nfd)], { utf8Flag: true })]);
    expect(decoded[0]).toBe('テクスチャ/がお.png'.normalize('NFC'));
    expect(decoded[0]).not.toBe(nfd);
  });

  it('falls back to CP437 without confidence when nothing decodes every name', () => {
    // A lone 0xA0 is invalid in UTF-8, Shift-JIS and GBK alike.
    const names = [raw([0x61, 0xa0, 0x2e, 0x70, 0x6e, 0x67])];
    expect(detectArchiveEncoding(names)).toEqual({ encoding: 'cp437', confident: false });
    expect(decodeAll(names)).toEqual(['aá.png']);
  });
});

describe('decodeCp437', () => {
  it('maps the full upper half', () => {
    const all = Uint8Array.from({ length: 128 }, (_, i) => 0x80 + i);
    const text = decodeCp437(all);
    expect(Array.from(text)).toHaveLength(128);
    expect(text.startsWith('ÇüéâäàåçêëèïîìÄÅ')).toBe(true);
    expect(text.endsWith('²■\u00A0')).toBe(true);
  });
});

describe('end to end through the zip reader', () => {
  it('round-trips a Windows-style Shift-JIS archive', () => {
    const zip = buildZip([
      { name: SJIS.mikuPmx, data: 'PMX ' },
      { name: SJIS.mikuFace, data: 'png' },
      { name: 'readme.txt', data: 'hello' },
    ]);
    const entries = readZipDirectory(zip);
    const names = entries.map((e) => ({ bytes: e.nameBytes, utf8Flag: e.utf8Flag, unicodePath: e.unicodePath }));
    expect(decodeAll(names)).toEqual(['初音ミク/初音ミク.pmx', '初音ミク/テクスチャ/顔.png', 'readme.txt']);
  });
});

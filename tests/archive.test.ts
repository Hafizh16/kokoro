import { describe, expect, it } from 'vitest';
import { openUpload, type UploadFile } from '../src/loading/archive';
import { KokoroError } from '../src/loading/errors';
import { openZipInline } from '../src/loading/zip/zipSource';
import { buildZip } from './helpers/zipWriter';

const opener = (buffer: ArrayBuffer) => Promise.resolve(openZipInline(new Uint8Array(buffer)));

function file(path: string, bytes: Uint8Array | string): UploadFile {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  return { path, blob: new Blob([data.slice().buffer]) };
}

const PMX = new Uint8Array([0x50, 0x4d, 0x58, 0x20, 0, 0, 0, 0x40]);
// 初音ミク/初音ミク.pmx in Shift-JIS, no UTF-8 flag.
const SJIS_MODEL = [0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e, 0x2f, 0x8f, 0x89, 0x89, 0xb9, 0x83, 0x7e, 0x83, 0x4e, 0x2e, 0x70, 0x6d, 0x78];

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(KokoroError);
  expect((error as KokoroError).code).toBe(code);
}

describe('openUpload', () => {
  it('lists a Shift-JIS zip with decoded names and reads entries lazily', async () => {
    const zip = buildZip([
      { name: SJIS_MODEL, data: PMX },
      { name: 'tex/Face.PNG', data: 'png' },
      { name: '__MACOSX/._junk', data: 'x' },
    ]);
    const opened = await openUpload([file('model.zip', zip)], opener);
    expect(opened.vfs.entries.map((e) => e.path)).toEqual(['初音ミク/初音ミク.pmx', 'tex/Face.PNG']);
    const pmx = opened.vfs.get('初音ミク/初音ミク.pmx');
    expect(pmx && Array.from(await pmx.read())).toEqual(Array.from(PMX));
    opened.close();
  });

  it('unwraps a zip inside a zip, one level deep', async () => {
    const inner = buildZip([{ name: 'model.pmx', data: PMX }, { name: 'tex/a.png', data: 'png' }]);
    const outer = buildZip([{ name: 'readme.txt', data: 'hi' }, { name: 'dl/inner.zip', data: inner }]);
    const opened = await openUpload([file('outer.zip', outer)], opener);
    expect(opened.vfs.entries.map((e) => e.path).sort()).toEqual(['dl/inner/model.pmx', 'dl/inner/tex/a.png', 'readme.txt']);
    expect(opened.notes.some((n) => n.kind === 'nested-zip')).toBe(true);
  });

  it('adds loose files and folder files with their relative paths', async () => {
    const opened = await openUpload([file('Miku/miku.pmx', PMX), file('Miku/tex/body.png', 'png')], opener);
    expect(opened.vfs.get('miku/MIKU.PMX')?.path).toBe('Miku/miku.pmx');
    expect(opened.vfs.get('Miku/tex/body.png')?.origin).toBe('files');
  });

  it('reports a RAR upload when nothing else is usable', async () => {
    await expectError(openUpload([file('model.rar', 'Rar!\x1a\x07\x01\x00rest')], opener), 'ARCHIVE_RAR');
  });

  it('skips a RAR with a note when a model arrived alongside it', async () => {
    const opened = await openUpload([file('extra.7z', new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4])), file('m.pmx', PMX)], opener);
    expect(opened.vfs.entries).toHaveLength(1);
    expect(opened.notes.map((n) => n.kind)).toContain('skipped-archive');
  });

  it('reports a fully encrypted zip', async () => {
    const zip = buildZip([{ name: 'model.pmx', data: PMX, encrypted: true }]);
    await expectError(openUpload([file('locked.zip', zip)], opener), 'ZIP_ENCRYPTED');
  });

  it('reports encrypted entries when read, and notes them', async () => {
    const zip = buildZip([{ name: 'model.pmx', data: PMX }, { name: 'tex/a.png', data: 'png', encrypted: true }]);
    const opened = await openUpload([file('m.zip', zip)], opener);
    expect(opened.notes.map((n) => n.kind)).toContain('encrypted-entries');
    await expectError(opened.vfs.get('tex/a.png')?.read() ?? Promise.resolve(), 'ZIP_ENCRYPTED');
  });

  it('reports an unsupported compression method on read', async () => {
    const zip = buildZip([{ name: 'model.pmx', data: PMX, method: 14 }]);
    const opened = await openUpload([file('lzma.zip', zip)], opener);
    await expectError(opened.vfs.get('model.pmx')?.read() ?? Promise.resolve(), 'ZIP_UNSUPPORTED_METHOD');
  });

  it('reports a truncated zip as damaged', async () => {
    const zip = buildZip([{ name: 'model.pmx', data: PMX }]);
    await expectError(openUpload([file('cut.zip', zip.subarray(0, zip.length - 30))], opener), 'ZIP_CORRUPT');
  });

  it('rejects an empty upload', async () => {
    await expectError(openUpload([], opener), 'EMPTY_UPLOAD');
  });
});

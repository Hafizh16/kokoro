import { describe, expect, it } from 'vitest';
import { resolveTextureReference } from '../src/loading/textureResolver';
import { Vfs } from '../src/loading/vfs';
import { isJunkPath, normalizePath, pathKey } from '../src/loading/paths';

function vfsOf(...paths: string[]): Vfs {
  const vfs = new Vfs();
  for (const p of paths) vfs.add(p, 1, 'test.zip', () => Promise.resolve(new Uint8Array()));
  return vfs;
}

function resolve(vfs: Vfs, model: string, ref: string): string {
  const r = resolveTextureReference(vfs, model, ref);
  if (r.kind === 'file') return `${r.rung}:${r.entry.path}`;
  if (r.kind === 'builtin-toon') return `builtin:${r.name}`;
  return 'missing';
}

describe('paths', () => {
  it('normalises Windows paths', () => {
    expect(normalizePath('tex\\face.png')).toBe('tex/face.png');
    expect(normalizePath('.\\tex\\.\\face.png')).toBe('tex/face.png');
    expect(normalizePath('model/../tex//face.png')).toBe('tex/face.png');
    expect(normalizePath('C:\\Users\\me\\Desktop\\Miku\\tex\\a.png')).toBe('Users/me/Desktop/Miku/tex/a.png');
    expect(normalizePath('tex\\face.png  ')).toBe('tex/face.png');
    expect(normalizePath('tex /face.png')).toBe('tex/face.png');
  });

  it('keys compare case-insensitively and across full/half-width forms', () => {
    expect(pathKey('Tex\\FACE.PNG')).toBe(pathKey('tex/face.png'));
    expect(pathKey('ﾃｸｽﾁｬ/顔.png')).toBe(pathKey('テクスチャ/顔.png'));
    expect(pathKey('ＴＥＸ/a.png')).toBe('tex/a.png');
  });

  it('recognises OS junk', () => {
    expect(isJunkPath('__MACOSX/model/._face.png')).toBe(true);
    expect(isJunkPath('model/.DS_Store')).toBe(true);
    expect(isJunkPath('model/Thumbs.db')).toBe(true);
    expect(isJunkPath('model/face.png')).toBe(false);
  });
});

describe('resolveTextureReference', () => {
  const model = 'Miku/Miku.pmx';

  it('1. exact path relative to the model', () => {
    expect(resolve(vfsOf('Miku/Miku.pmx', 'Miku/tex/face.png'), model, 'tex\\face.png')).toBe('exact:Miku/tex/face.png');
  });

  it('1. exact match ignores case, slash direction and NFC/NFD differences', () => {
    const vfs = vfsOf('Miku/TEX/Face.PNG', 'Miku/テクスチャ/が.png');
    expect(resolve(vfs, model, 'tex\\face.png')).toBe('exact:Miku/TEX/Face.PNG');
    expect(resolve(vfs, model, 'テクスチャ\\が.png'.normalize('NFD'))).toBe('exact:Miku/テクスチャ/が.png');
  });

  it('1. resolves `..` relative to the model folder', () => {
    expect(resolve(vfsOf('pack/shared/eye.png', 'pack/Miku/Miku.pmx'), 'pack/Miku/Miku.pmx', '..\\shared\\eye.png')).toBe('exact:pack/shared/eye.png');
  });

  it('2. falls back to the archive root', () => {
    expect(resolve(vfsOf('tex/face.png', 'Miku/Miku.pmx'), model, 'tex\\face.png')).toBe('root:tex/face.png');
  });

  it('3. finds the file name anywhere, preferring matching parent folders', () => {
    const vfs = vfsOf('Miku/old/face.png', 'Miku/Texture/tex/face.png', 'other/face.png');
    expect(resolve(vfs, model, 'tex\\face.png')).toBe('basename:Miku/Texture/tex/face.png');
  });

  it('3. prefers files under the model folder, then the nearest folder', () => {
    const vfs = vfsOf('zzz/face.png', 'Miku/deep/er/face.png', 'Miku/near/face.png');
    expect(resolve(vfs, model, 'face.png')).toBe('basename:Miku/near/face.png');
  });

  it('3. handles absolute paths left in the PMX by the author', () => {
    const vfs = vfsOf('Miku/tex/skin.bmp');
    expect(resolve(vfs, model, 'C:\\Users\\author\\Desktop\\MikuWIP\\tex\\skin.bmp')).toBe('basename:Miku/tex/skin.bmp');
  });

  it('3. survives iPadOS flattening a folder upload into loose files', () => {
    const vfs = vfsOf('Miku.pmx', 'face.png', 'hair.png');
    expect(resolve(vfs, 'Miku.pmx', 'tex\\hair.png')).toBe('basename:hair.png');
  });

  it('4. swaps the image extension when the textures were converted', () => {
    const vfs = vfsOf('Miku/tex/body.png', 'Miku/tex/body.txt');
    expect(resolve(vfs, model, 'tex\\body.bmp')).toBe('extension:Miku/tex/body.png');
    expect(resolve(vfsOf('Miku/sph/metal.bmp'), model, 'sph\\metal.sph')).toBe('extension:Miku/sph/metal.bmp');
  });

  it('5. maps MMD standard toon names to the built-in ramps', () => {
    expect(resolve(vfsOf('Miku/Miku.pmx'), model, 'toon02.bmp')).toBe('builtin:toon02.bmp');
    expect(resolve(vfsOf('Miku/Miku.pmx'), model, 'TOON10.BMP')).toBe('builtin:toon10.bmp');
  });

  it('5. a toon file shipped in the archive wins over the built-in', () => {
    expect(resolve(vfsOf('Miku/toon01.bmp'), model, 'toon01.bmp')).toBe('exact:Miku/toon01.bmp');
  });

  it('6. reports missing files', () => {
    expect(resolve(vfsOf('Miku/Miku.pmx'), model, 'tex\\nothing.png')).toBe('missing');
    expect(resolve(vfsOf('Miku/Miku.pmx'), model, '')).toBe('missing');
  });
});

describe('Vfs', () => {
  it('drops junk and duplicate paths and summarises contents', () => {
    const vfs = vfsOf('a/face.png', 'A/FACE.png', '__MACOSX/a/._face.png', 'a/hair.bmp', 'a/readme.txt', 'a/m.vmd');
    expect(vfs.entries.map((e) => e.path)).toEqual(['a/face.png', 'a/hair.bmp', 'a/readme.txt', 'a/m.vmd']);
    expect(vfs.summary()).toBe('2 images, 1 text file, 1 motion');
  });
});

import { dirname, extname, joinPath, normalizePath, pathKey, segments } from './paths';
import { baseKey, stemKey, type TextureIndex } from './vfs';

/**
 * The texture lookup ladder (DESIGN §5.3). PMX texture references are relative to
 * the model file and are frequently wrong; each rung tolerates a more common kind
 * of mistake than the one before.
 */
export type ResolveRung = 'exact' | 'root' | 'basename' | 'extension';

export type TextureResolution<E> =
  | { readonly kind: 'file'; readonly entry: E; readonly rung: ResolveRung }
  | { readonly kind: 'builtin-toon'; readonly name: string }
  | { readonly kind: 'missing' };

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'bmp', 'tga', 'dds', 'gif', 'webp', 'spa', 'sph',
]);

const BUILTIN_TOON = /^toon(0[1-9]|10)\.bmp$/;

function trailingDirMatch(candidateDir: string[], refDir: string[]): number {
  let n = 0;
  while (
    n < candidateDir.length &&
    n < refDir.length &&
    candidateDir[candidateDir.length - 1 - n] === refDir[refDir.length - 1 - n]
  ) {
    n++;
  }
  return n;
}

function dirDistance(a: string[], b: string[]): number {
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  return a.length - common + (b.length - common);
}

/**
 * Orders candidates that share a name: most matching trailing folders with the
 * reference first (`tex/a.png` beats `old/a.png` for `tex\a.png`), then files under
 * the model's own folder, then the nearest folder, then alphabetical for stability.
 */
function pickBest<E extends { readonly path: string; readonly key: string }>(
  candidates: readonly E[],
  refKey: string,
  modelDirKey: string,
): E | undefined {
  const refDir = segments(dirname(refKey)).filter((s) => s !== '..');
  const modelDir = segments(modelDirKey);
  let best: { entry: E; rank: [number, number, number] } | undefined;
  for (const entry of candidates) {
    const dir = segments(dirname(entry.key));
    const under = modelDirKey === '' || entry.key.startsWith(`${modelDirKey}/`) ? 1 : 0;
    const rank: [number, number, number] = [trailingDirMatch(dir, refDir), under, -dirDistance(dir, modelDir)];
    if (
      !best ||
      rank[0] > best.rank[0] ||
      (rank[0] === best.rank[0] && rank[1] > best.rank[1]) ||
      (rank[0] === best.rank[0] && rank[1] === best.rank[1] && rank[2] > best.rank[2]) ||
      (rank[0] === best.rank[0] && rank[1] === best.rank[1] && rank[2] === best.rank[2] && entry.key < best.entry.key)
    ) {
      best = { entry, rank };
    }
  }
  return best?.entry;
}

export function resolveTextureReference<E extends { readonly path: string; readonly key: string }>(
  index: TextureIndex<E>,
  modelPath: string,
  reference: string,
): TextureResolution<E> {
  const modelDir = dirname(normalizePath(modelPath));
  const modelDirKey = pathKey(modelDir);
  // Keep `..` in the raw reference for exact resolution, but not for similarity.
  const refKey = pathKey(reference);
  if (refKey === '') return { kind: 'missing' };

  // 1. Exact: relative to the model's folder.
  const exact = index.byKey.get(pathKey(joinPath(modelDir, reference)));
  if (exact) return { kind: 'file', entry: exact, rung: 'exact' };

  // 2. Relative to the archive root.
  const root = index.byKey.get(refKey);
  if (root) return { kind: 'file', entry: root, rung: 'root' };

  // 3. Same file name anywhere in the upload.
  const sameName = index.byBase.get(baseKey(reference));
  const byName = sameName ? pickBest(sameName, refKey, modelDirKey) : undefined;
  if (byName) return { kind: 'file', entry: byName, rung: 'basename' };

  // 4. Same name with another image extension (textures converted, PMX not updated).
  const refExt = extname(refKey);
  const sameStem = (index.byStem.get(stemKey(reference)) ?? []).filter((e) => {
    const ext = extname(e.key);
    return ext !== refExt && IMAGE_EXTENSIONS.has(ext);
  });
  const byStem = pickBest(sameStem, refKey, modelDirKey);
  if (byStem) return { kind: 'file', entry: byStem, rung: 'extension' };

  // 5. MMD's standard toon ramps, shipped with the app.
  const base = baseKey(reference);
  if (BUILTIN_TOON.test(base)) return { kind: 'builtin-toon', name: base };

  return { kind: 'missing' };
}

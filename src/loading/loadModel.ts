import { ThreeMmdLoader, type ThreeMmdModel } from '@yohawing/three-mmd-loader';
import type { MmdPhysicsBackend } from '@yohawing/three-mmd-loader/physics';
import { createBulletBackend } from './bullet';
import { builtinToonUrl } from './builtinToons';
import { KokoroError, loadErrors } from './errors';
import { readModelHeader, type ModelHeader } from './modelHeader';
import { basename, extname } from './paths';
import { readMorphPanels, type MorphPanelRecord } from './morphPanels';
import { summarizePhysics, type PhysicsSummary } from './physicsScan';
import { sniffBytes } from './sniff';
import { prepareTexture } from './textureBlob';
import { resolveTextureReference, type ResolveRung } from './textureResolver';
import type { Vfs, VfsEntry } from './vfs';

export type LoadPhase = 'unpacking' | 'model' | 'textures' | 'warmup';

export interface LoadProgress {
  readonly phase: LoadPhase;
  /** 0..1 across the whole load. */
  readonly fraction: number;
  readonly label: string;
}

export interface ModelCandidate {
  readonly entry: VfsEntry;
  readonly header: ModelHeader | null;
  /** Files whose texture tables overlap heavily with another candidate's. */
  readonly variantOf: string | null;
}

export interface TextureReport {
  readonly requested: number;
  readonly resolved: number;
  readonly byRung: Readonly<Record<ResolveRung | 'builtin', number>>;
  readonly missing: readonly string[];
  readonly downscaled: number;
  readonly transcoded: number;
}

export interface LoadedCharacter {
  readonly model: ThreeMmdModel;
  readonly modelPath: string;
  readonly header: ModelHeader;
  readonly textures: TextureReport;
  readonly motions: readonly VfsEntry[];
  readonly diagnostics: readonly string[];
  readonly loadMs: number;
  readonly physics: PhysicsReport;
  /** Each morph's name and editor panel, read from the file (null if unreadable). */
  readonly morphPanels: readonly MorphPanelRecord[] | null;
}

/** How hair and cloth will move: real Bullet physics, or our spring fallback. */
export interface PhysicsReport {
  readonly summary: PhysicsSummary | null;
  readonly engine: 'bullet' | 'none';
  /** Why Bullet isn't running on a model that has dynamic bodies. */
  readonly problem: string | null;
}

export interface LoadOptions {
  readonly onProgress: (progress: LoadProgress) => void;
  /** Asked when the upload holds several models. Resolve null to cancel. */
  readonly pickModel: (candidates: readonly ModelCandidate[]) => Promise<ModelCandidate | null>;
  /** A remembered choice; used without asking when it still exists. */
  readonly preferredPath?: string | undefined;
  readonly maxTextureSize: number;
}

export class LoadCancelled extends Error {
  constructor() {
    super('Load cancelled');
    this.name = 'LoadCancelled';
  }
}

/** Progress budget per phase (DESIGN §5.5). */
const PHASES: Record<LoadPhase, readonly [number, number]> = {
  unpacking: [0, 0.2],
  model: [0.2, 0.35],
  textures: [0.35, 0.9],
  warmup: [0.9, 1],
};

export function phaseProgress(phase: LoadPhase, local: number, label: string): LoadProgress {
  const [from, to] = PHASES[phase];
  return { phase, fraction: from + (to - from) * Math.min(1, Math.max(0, local)), label };
}

async function readCandidate(entry: VfsEntry): Promise<{ bytes: Uint8Array; header: ModelHeader | null }> {
  const bytes = await entry.read();
  try {
    return { bytes, header: readModelHeader(bytes) };
  } catch {
    return { bytes, header: null };
  }
}

/** Two models sharing most of their textures are almost always outfit variants. */
function markVariants(list: { entry: VfsEntry; header: ModelHeader | null }[]): ModelCandidate[] {
  const sets = list.map((c) => new Set((c.header?.textures ?? []).map((t) => basename(t.replace(/\\/g, '/')).toLowerCase())));
  return list.map((c, i) => {
    const mine = sets[i];
    let variantOf: string | null = null;
    if (mine && mine.size >= 3) {
      for (let j = 0; j < list.length && variantOf === null; j++) {
        const other = sets[j];
        if (j === i || !other) continue;
        let shared = 0;
        for (const t of mine) if (other.has(t)) shared++;
        if (shared / Math.min(mine.size, other.size) >= 0.6) variantOf = list[j]?.entry.path ?? null;
      }
    }
    return { entry: c.entry, header: c.header, variantOf };
  });
}

function sortModels(entries: VfsEntry[]): VfsEntry[] {
  return [...entries].sort((a, b) => {
    const depth = a.path.split('/').length - b.path.split('/').length;
    return depth !== 0 ? depth : a.path.localeCompare(b.path);
  });
}

async function chooseModel(vfs: Vfs, options: LoadOptions): Promise<{ entry: VfsEntry; bytes: Uint8Array; header: ModelHeader }> {
  const models = sortModels(vfs.withExtension('pmx', 'pmd'));
  if (models.length === 0) {
    if (vfs.withExtension('vmd', 'vpd').length > 0) throw loadErrors.motionOnly();
    throw loadErrors.noModel(vfs.summary());
  }

  const preferred = options.preferredPath === undefined ? undefined : vfs.get(options.preferredPath);
  let chosen: VfsEntry;
  let cached: { bytes: Uint8Array; header: ModelHeader | null } | undefined;

  if (preferred && models.includes(preferred)) {
    chosen = preferred;
  } else if (models.length === 1 && models[0]) {
    chosen = models[0];
  } else {
    const read: { entry: VfsEntry; bytes: Uint8Array; header: ModelHeader | null }[] = [];
    for (const [i, entry] of models.entries()) {
      options.onProgress(phaseProgress('model', i / models.length, `Reading ${models.length} models`));
      read.push({ entry, ...(await readCandidate(entry)) });
    }
    const pick = await options.pickModel(markVariants(read));
    if (!pick) throw new LoadCancelled();
    chosen = pick.entry;
    cached = read.find((r) => r.entry === pick.entry);
  }

  options.onProgress(phaseProgress('model', 0.5, 'Reading model'));
  const { bytes } = cached ?? (await readCandidate(chosen));
  const kind = sniffBytes(bytes.subarray(0, 32));
  if (kind !== 'pmx' && kind !== 'pmd') throw loadErrors.modelCorrupt(basename(chosen.path), `Unexpected file signature (${kind})`);
  let header: ModelHeader;
  try {
    header = readModelHeader(bytes);
  } catch (error) {
    throw loadErrors.modelCorrupt(basename(chosen.path), error instanceof Error ? error.message : String(error));
  }
  return { entry: chosen, bytes, header };
}

/**
 * Turns an opened upload into a ready-to-render model: picks the model file, resolves
 * every texture through the lookup ladder, and reports what was found, fixed or missing.
 */
export async function loadCharacter(vfs: Vfs, options: LoadOptions): Promise<LoadedCharacter> {
  const started = performance.now();
  const { entry: modelEntry, bytes, header } = await chooseModel(vfs, options);
  const modelPath = modelEntry.path;

  const byRung: Record<ResolveRung | 'builtin', number> = { exact: 0, root: 0, basename: 0, extension: 0, builtin: 0 };
  const missing = new Set<string>();
  const cache = new Map<string, Promise<Blob | string | undefined>>();
  const total = Math.max(1, new Set(header.textures.map((t) => t.toLowerCase())).size);
  let done = 0;
  let downscaled = 0;
  let transcoded = 0;
  const diagnostics: string[] = [];

  const tick = (): void => {
    done++;
    options.onProgress(phaseProgress('textures', done / total, `Textures ${Math.min(done, total)} / ${total}`));
  };

  const resolveOne = async (reference: string): Promise<Blob | string | undefined> => {
    const result = resolveTextureReference(vfs, modelPath, reference);
    try {
      switch (result.kind) {
        case 'file': {
          let data: Uint8Array;
          try {
            data = await result.entry.read();
          } catch (error) {
            missing.add(basename(reference.replace(/\\/g, '/')));
            diagnostics.push(`Couldn't read ${result.entry.path}: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
          }
          const prepared = await prepareTexture(data, result.entry.path, reference, options.maxTextureSize);
          byRung[result.rung]++;
          if (prepared.downscaled) downscaled++;
          if (prepared.transcoded) transcoded++;
          if (result.rung !== 'exact') diagnostics.push(`Texture "${reference}" → ${result.entry.path} (${result.rung})`);
          return prepared.blob;
        }
        case 'builtin-toon': {
          const url = builtinToonUrl(result.name);
          if (url === undefined) {
            missing.add(result.name);
            return undefined;
          }
          byRung.builtin++;
          return url;
        }
        case 'missing':
          missing.add(basename(reference.replace(/\\/g, '/')));
          return undefined;
      }
    } finally {
      tick();
    }
  };

  // Models with dynamic rigid bodies get Bullet; the rest use the spring fallback.
  const summary = header.format === 'pmx' ? summarizePhysics(bytes) : null;
  const morphPanels = readMorphPanels(bytes, header.format);
  if (!morphPanels) diagnostics.push('Morph panels unreadable; expressions are grouped by name instead.');
  let backend: MmdPhysicsBackend | null = null;
  let problem: string | null = null;
  if (summary && summary.dynamicBodies > 0) {
    try {
      backend = await createBulletBackend();
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      diagnostics.push(`Physics unavailable, using spring fallback: ${problem}`);
    }
  }

  const loader = new ThreeMmdLoader({
    runtime: backend ? { physics: 'external', physicsBackend: backend } : { physics: 'none' },
    textureResolver: {
      resolve(reference: string) {
        const key = reference.toLowerCase();
        let pending = cache.get(key);
        if (!pending) {
          pending = resolveOne(reference);
          cache.set(key, pending);
        }
        return pending;
      },
    },
  });

  options.onProgress(phaseProgress('textures', 0, `Textures 0 / ${total}`));
  let model: ThreeMmdModel;
  try {
    model = await loader.loadModel(bytes);
  } catch (error) {
    if (error instanceof KokoroError) throw error;
    throw loadErrors.modelCorrupt(basename(modelPath), error instanceof Error ? error.message : String(error));
  }

  for (const d of model.diagnostics.textures) diagnostics.push(`${d.code} (${d.textureKind}, material ${d.materialIndex}): ${d.path}`);
  if (model.diagnostics.core.kind !== 'wasm') diagnostics.push(`Parser core: ${model.diagnostics.core.kind}`);

  const resolved = Object.values(byRung).reduce((s, n) => s + n, 0);
  return {
    model,
    modelPath,
    header,
    textures: { requested: cache.size, resolved, byRung, missing: [...missing].sort(), downscaled, transcoded },
    motions: vfs.withExtension('vmd'),
    diagnostics,
    loadMs: performance.now() - started,
    physics: { summary, engine: backend ? 'bullet' : 'none', problem },
    morphPanels,
  };
}

/** True when a file name looks like a model, for the upload hint. */
export function isModelPath(path: string): boolean {
  const ext = extname(path);
  return ext === 'pmx' || ext === 'pmd';
}

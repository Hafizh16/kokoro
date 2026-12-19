import { basename, extname, isJunkPath, normalizePath, pathKey, stem } from './paths';

/** One file from an upload: a zip entry or a loose file. Bytes are read on demand. */
export interface VfsEntry {
  /** Normalised display path, e.g. `初音ミク/tex/face.png`. */
  readonly path: string;
  /** Lookup key (NFKC, lower-case). */
  readonly key: string;
  readonly size: number;
  /** Where it came from: the zip's file name, or "files". */
  readonly origin: string;
  read(): Promise<Uint8Array>;
}

export interface TextureIndex<E extends { readonly path: string; readonly key: string }> {
  readonly byKey: ReadonlyMap<string, E>;
  readonly byBase: ReadonlyMap<string, readonly E[]>;
  readonly byStem: ReadonlyMap<string, readonly E[]>;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function baseKey(path: string): string {
  return basename(pathKey(path));
}

export function stemKey(path: string): string {
  return stem(pathKey(path));
}

/** Virtual file system over everything the user uploaded. */
export class Vfs implements TextureIndex<VfsEntry> {
  readonly entries: VfsEntry[] = [];
  readonly byKey = new Map<string, VfsEntry>();
  readonly byBase = new Map<string, VfsEntry[]>();
  readonly byStem = new Map<string, VfsEntry[]>();

  /** Adds a file; returns null for junk, empty paths and duplicate paths (first wins). */
  add(rawPath: string, size: number, origin: string, read: () => Promise<Uint8Array>): VfsEntry | null {
    const path = normalizePath(rawPath);
    if (path === '' || isJunkPath(path)) return null;
    const key = pathKey(path);
    if (this.byKey.has(key)) return null;
    const entry: VfsEntry = { path, key, size, origin, read };
    this.entries.push(entry);
    this.byKey.set(key, entry);
    push(this.byBase, basename(key), entry);
    push(this.byStem, stem(key), entry);
    return entry;
  }

  get(path: string): VfsEntry | undefined {
    return this.byKey.get(pathKey(path));
  }

  withExtension(...extensions: string[]): VfsEntry[] {
    const wanted = new Set(extensions);
    return this.entries.filter((e) => wanted.has(extname(e.path)));
  }

  /** "14 images, 1 text file" style summary, used in error messages. */
  summary(): string {
    if (this.entries.length === 0) return 'no files';
    const groups = new Map<string, number>();
    for (const e of this.entries) {
      const ext = extname(e.path);
      const label = IMAGE_LABEL.has(ext) ? 'image' : ext === 'txt' ? 'text file' : ext === 'vmd' ? 'motion' : ext === '' ? 'file' : `.${ext} file`;
      groups.set(label, (groups.get(label) ?? 0) + 1);
    }
    return [...groups.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([label, n]) => `${n} ${label}${n === 1 ? '' : 's'}`)
      .join(', ');
  }
}

const IMAGE_LABEL = new Set(['png', 'jpg', 'jpeg', 'bmp', 'tga', 'spa', 'sph', 'dds', 'gif', 'webp']);

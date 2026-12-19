/**
 * Path handling for MMD archives. PMX files reference textures with Windows paths
 * (backslashes, wrong case, sometimes absolute drive paths or trailing spaces), so
 * every path is normalised before it is compared.
 */

/** Canonical display form: forward slashes, `.`/`..` collapsed, NFC, no drive letter. */
export function normalizePath(input: string): string {
  const unified = input.normalize('NFC').replace(/\\/g, '/').trim();
  const withoutDrive = unified.replace(/^[a-zA-Z]:\//, '').replace(/^\/+/, '');
  const out: string[] = [];
  for (const raw of withoutDrive.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') {
      out.pop();
      continue;
    }
    // Windows silently drops trailing spaces and dots from file names.
    const segment = raw.replace(/[ .]+$/u, '');
    if (segment !== '') out.push(segment);
  }
  return out.join('/');
}

/**
 * Lookup key: normalised path, NFKC (full-width ↔ half-width forms compare equal)
 * and lower-cased, so `Tex\FACE.PNG` and `tex/face.png` meet.
 */
export function pathKey(input: string): string {
  return normalizePath(input).normalize('NFKC').toLowerCase();
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Lower-case extension without the dot, or '' when there is none. */
export function extname(path: string): string {
  const base = basename(path);
  const i = base.lastIndexOf('.');
  return i <= 0 ? '' : base.slice(i + 1).toLowerCase();
}

export function stem(path: string): string {
  const base = basename(path);
  const i = base.lastIndexOf('.');
  return i <= 0 ? base : base.slice(0, i);
}

export function joinPath(dir: string, relative: string): string {
  return normalizePath(dir === '' ? relative : `${dir}/${relative}`);
}

export function segments(path: string): string[] {
  return path === '' ? [] : path.split('/');
}

const JUNK_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** OS clutter that ships inside zips and must never be mistaken for model data. */
export function isJunkPath(path: string): boolean {
  const key = path.toLowerCase();
  if (key.startsWith('__macosx/') || key.includes('/__macosx/')) return true;
  const base = basename(key);
  return JUNK_BASENAMES.has(base) || base.startsWith('._');
}

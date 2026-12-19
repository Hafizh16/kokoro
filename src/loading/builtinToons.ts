/**
 * URLs for MMD's ten shared toon ramps (toon01.bmp … toon10.bmp). The loader already
 * uses them for PMX "shared toon" indices; these URLs cover models that reference the
 * same files by name without shipping them.
 */
const urls = import.meta.glob<string>('/node_modules/@yohawing/three-mmd-loader/dist/three/assets/mmd/toon*.bmp', {
  query: '?url',
  import: 'default',
  eager: true,
});

const byName = new Map<string, string>();
for (const [path, url] of Object.entries(urls)) {
  byName.set(path.slice(path.lastIndexOf('/') + 1).toLowerCase(), url);
}

export function builtinToonUrl(name: string): string | undefined {
  return byName.get(name.toLowerCase());
}

export function builtinToonCount(): number {
  return byName.size;
}

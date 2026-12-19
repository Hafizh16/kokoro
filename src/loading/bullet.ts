import { createCustomBulletMmdPhysicsBackend, type MmdPhysicsBackend } from '@yohawing/three-mmd-loader/physics';

/**
 * The loader's Bullet build, served from our own origin and fetched only for models
 * with dynamic rigid bodies. Its script looks for the .wasm beside itself; Vite
 * renames both, so we point it at the emitted file.
 */
const assets = import.meta.glob<string>('/node_modules/@yohawing/three-mmd-loader/dist/physics/mmd/mmd_bullet.{js,wasm}', {
  query: '?url',
  import: 'default',
  eager: true,
});

function asset(ext: string): string {
  const entry = Object.entries(assets).find(([path]) => path.endsWith(`mmd_bullet.${ext}`));
  if (!entry) throw new Error(`Bullet ${ext} is missing from the build`);
  return entry[1];
}

type BulletFactory = (module?: { locateFile?: (path: string, prefix: string) => string }) => Promise<unknown>;

let modulePromise: Promise<unknown> | null = null;

function loadScript(src: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = window.setTimeout(() => {
      reject(new Error('Timed out loading physics'));
    }, timeoutMs);
    script.async = true;
    script.src = src;
    script.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('Could not load physics'));
    };
    document.head.appendChild(script);
  });
}

async function loadModule(): Promise<unknown> {
  const global = globalThis as { MmdBullet?: BulletFactory };
  if (typeof global.MmdBullet !== 'function') await loadScript(asset('js'), 15_000);
  const factory = global.MmdBullet;
  if (typeof factory !== 'function') throw new Error('Physics did not initialise');
  const wasm = asset('wasm');
  return factory({ locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasm : prefix + path) });
}

/** A fresh Bullet backend for one model; the WASM module itself is shared. */
export async function createBulletBackend(): Promise<MmdPhysicsBackend> {
  modulePromise ??= loadModule().catch((error: unknown) => {
    modulePromise = null;
    throw error;
  });
  const module = await modulePromise;
  return createCustomBulletMmdPhysicsBackend(module as Parameters<typeof createCustomBulletMmdPhysicsBackend>[0]);
}

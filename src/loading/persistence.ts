import type { UploadFile } from './archive';

/**
 * "Remember her on this device": the original upload (zip or loose files) and the
 * chosen model path, kept in IndexedDB so the next visit opens straight into the
 * scene. Local only, never uploaded. Every call is best-effort: private browsing and
 * full disks make IndexedDB fail, and that must never break loading.
 */

const DB_NAME = 'kokoro';
const DB_VERSION = 1;
const STORE = 'session';
const KEY = 'last';
const PREFS_KEY = 'kokoro.remember';

export interface StoredSession {
  readonly version: 1;
  readonly files: readonly { readonly path: string; readonly blob: Blob }[];
  readonly modelPath: string;
  readonly modelName: string;
  readonly savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB open failed'));
    };
    request.onblocked = () => {
      reject(new Error('IndexedDB blocked'));
    };
  });
}

async function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest | null): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = body(tx.objectStore(STORE));
      tx.oncomplete = () => {
        resolve(request ? (request.result as T) : undefined);
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('IndexedDB transaction failed'));
      };
      tx.onabort = () => {
        reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
  } finally {
    db.close();
  }
}

export function rememberEnabled(): boolean {
  try {
    return localStorage.getItem(PREFS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setRememberEnabled(on: boolean): void {
  try {
    localStorage.setItem(PREFS_KEY, on ? 'on' : 'off');
  } catch {
    // Storage disabled: the choice lasts for this visit only.
  }
}

export async function saveSession(files: readonly UploadFile[], modelPath: string, modelName: string): Promise<boolean> {
  const session: StoredSession = {
    version: 1,
    // Copy into plain Blobs: some browsers refuse to store File objects from <input>.
    files: files.map((f) => ({ path: f.path, blob: f.blob.slice(0, f.blob.size, f.blob.type) })),
    modelPath,
    modelName,
    savedAt: Date.now(),
  };
  try {
    await run('readwrite', (store) => store.put(session, KEY));
    void navigator.storage.persist().catch(() => false);
    return true;
  } catch {
    return false;
  }
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<StoredSession>;
  return v.version === 1 && Array.isArray(v.files) && typeof v.modelPath === 'string' && typeof v.modelName === 'string';
}

export async function loadSession(): Promise<StoredSession | null> {
  try {
    const value = await run<unknown>('readonly', (store) => store.get(KEY));
    return isStoredSession(value) && value.files.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await run('readwrite', (store) => store.delete(KEY));
  } catch {
    // Nothing stored, or storage unavailable: either way there is nothing to forget.
  }
}

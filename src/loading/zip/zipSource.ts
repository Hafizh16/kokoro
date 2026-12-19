import { readZipDirectory, readZipEntryData, ZipFormatError, type ZipEntryRecord } from './zipReader';
import { failureToError, type ZipWorkerRequest, type ZipWorkerResponse } from './zipProtocol';

/**
 * An opened zip archive. Entries are listed up front and decompressed one at a time
 * on demand, so a 60 MB archive never sits in memory twice.
 */
export interface ZipSource {
  readonly entries: readonly ZipEntryRecord[];
  read(entry: ZipEntryRecord): Promise<Uint8Array>;
  close(): void;
}

/** Same-thread implementation, used in tests and when workers are unavailable. */
export function openZipInline(bytes: Uint8Array): ZipSource {
  const entries = readZipDirectory(bytes);
  return {
    entries,
    read: (entry) => Promise.resolve().then(() => readZipEntryData(bytes, entry)),
    close: () => undefined,
  };
}

/**
 * Opens the archive inside a module worker so inflating textures never blocks a
 * frame. The buffer is transferred, not copied. Falls back to the same thread if the
 * worker can't start (old browsers, strict sandboxes).
 */
export async function openZip(buffer: ArrayBuffer): Promise<ZipSource> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./zipWorker.ts', import.meta.url), { type: 'module', name: 'kokoro-zip' });
  } catch {
    return openZipInline(new Uint8Array(buffer));
  }

  let nextId = 1;
  const pending = new Map<number, { resolve: (value: ZipWorkerResponse) => void; reject: (error: Error) => void }>();
  const failAll = (error: Error): void => {
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  worker.onmessage = (event: MessageEvent<ZipWorkerResponse>) => {
    const p = pending.get(event.data.id);
    if (!p) return;
    pending.delete(event.data.id);
    if (event.data.type === 'error') p.reject(failureToError(event.data.failure));
    else p.resolve(event.data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    failAll(new Error(event.message || 'The unzip worker stopped'));
  };

  const call = (request: ZipWorkerRequest, transfer: Transferable[] = []): Promise<ZipWorkerResponse> =>
    new Promise((resolve, reject) => {
      pending.set(request.id, { resolve, reject });
      worker.postMessage(request, transfer);
    });

  let opened: ZipWorkerResponse;
  try {
    opened = await call({ type: 'open', id: nextId++, buffer }, [buffer]);
  } catch (error) {
    worker.terminate();
    throw error;
  }
  if (opened.type !== 'opened') {
    worker.terminate();
    throw new ZipFormatError('Unexpected reply from the unzip worker');
  }

  let closed = false;
  return {
    entries: opened.entries,
    async read(entry) {
      if (closed) throw new Error('The archive was closed');
      const reply = await call({ type: 'read', id: nextId++, index: entry.index });
      if (reply.type !== 'data') throw new ZipFormatError('Unexpected reply from the unzip worker');
      return reply.bytes;
    },
    close() {
      if (closed) return;
      closed = true;
      failAll(new Error('The archive was closed'));
      worker.terminate();
    },
  };
}

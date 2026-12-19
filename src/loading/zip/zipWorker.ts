/**
 * Unzip worker. Holds one archive buffer, lists its directory and decompresses
 * entries on request. Each reply's bytes are transferred to the main thread.
 */
import { readZipDirectory, readZipEntryData, type ZipEntryRecord } from './zipReader';
import { describeFailure, type ZipWorkerRequest, type ZipWorkerResponse } from './zipProtocol';

/** The slice of DedicatedWorkerGlobalScope this file uses (the DOM lib types `self` as Window). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<ZipWorkerRequest>) => void) | null;
  postMessage(message: ZipWorkerResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let archive: Uint8Array | null = null;
let entries: ZipEntryRecord[] = [];

function reply(message: ZipWorkerResponse, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

scope.onmessage = (event) => {
  const request = event.data;
  try {
    if (request.type === 'open') {
      archive = new Uint8Array(request.buffer);
      entries = readZipDirectory(archive);
      reply({ type: 'opened', id: request.id, entries });
      return;
    }
    const entry = entries[request.index];
    if (!archive || !entry) throw new Error(`No entry ${request.index}`);
    const bytes = readZipEntryData(archive, entry);
    reply({ type: 'data', id: request.id, bytes }, [bytes.buffer]);
  } catch (error) {
    reply({ type: 'error', id: request.id, failure: describeFailure(error) });
  }
};

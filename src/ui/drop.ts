import type { UploadFile } from '../loading/archive';

/** Minimal File and Directory Entries API types (not in the DOM lib for all targets). */
interface EntryLike {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  readonly fullPath: string;
}
interface FileEntryLike extends EntryLike {
  file(success: (file: File) => void, failure: (error: unknown) => void): void;
}
interface DirectoryEntryLike extends EntryLike {
  createReader(): { readEntries(success: (entries: EntryLike[]) => void, failure: (error: unknown) => void): void };
}

function readFile(entry: FileEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

async function readDirectory(entry: DirectoryEntryLike): Promise<EntryLike[]> {
  const reader = entry.createReader();
  const all: EntryLike[] = [];
  // readEntries returns at most ~100 entries per call; keep reading until empty.
  for (;;) {
    const batch = await new Promise<EntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

async function walk(entry: EntryLike, out: UploadFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await readFile(entry as FileEntryLike);
    out.push({ path: entry.fullPath.replace(/^\//, '') || file.name, blob: file });
    return;
  }
  if (entry.isDirectory) {
    for (const child of await readDirectory(entry as DirectoryEntryLike)) await walk(child, out);
  }
}

/** Files from a drop, walking dropped folders so their structure survives. */
export async function filesFromDrop(transfer: DataTransfer): Promise<UploadFile[]> {
  const entries: EntryLike[] = [];
  for (const item of Array.from(transfer.items)) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry() as EntryLike | null;
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) return Array.from(transfer.files).map((f) => ({ path: f.name, blob: f }));
  const out: UploadFile[] = [];
  try {
    for (const entry of entries) await walk(entry, out);
  } catch {
    return Array.from(transfer.files).map((f) => ({ path: f.name, blob: f }));
  }
  return out;
}

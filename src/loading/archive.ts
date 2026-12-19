import { KokoroError, loadErrors } from './errors';
import { decodeZipName, detectArchiveEncoding, type EncodingDecision } from './filenameEncoding';
import { dirname, extname, joinPath, normalizePath, stem } from './paths';
import { sniffBytes } from './sniff';
import { Vfs } from './vfs';
import { ZipFormatError, ZipMethodError, type ZipEntryRecord } from './zip/zipReader';
import type { ZipSource } from './zip/zipSource';

/** One file the person chose: a zip, a loose file, or a file inside a chosen folder. */
export interface UploadFile {
  /** Path as the browser reports it (`webkitRelativePath` for folders, else the name). */
  readonly path: string;
  readonly blob: Blob;
}

export interface ArchiveNote {
  readonly kind: 'encoding' | 'nested-zip' | 'skipped-archive' | 'encrypted-entries';
  readonly message: string;
}

export interface OpenedUpload {
  readonly vfs: Vfs;
  readonly notes: readonly ArchiveNote[];
  /** Total bytes of the files as uploaded. */
  readonly uploadBytes: number;
  /** Releases unzip workers. Entries can't be read afterwards. */
  close(): void;
}

export type ZipOpener = (buffer: ArrayBuffer) => Promise<ZipSource>;

/** More than this, unpacked, is more than a tablet tab can hold alongside WebGL. */
export const MAX_UNPACKED_BYTES = 1.5 * 1024 ** 3;

const NESTED_ZIP_LIMIT = 1;

interface Context {
  readonly vfs: Vfs;
  readonly notes: ArchiveNote[];
  readonly sources: ZipSource[];
  readonly openZip: ZipOpener;
  /** The first unsupported archive seen; reported only if nothing else loads. */
  deferred: KokoroError | null;
}

async function readBlob(file: UploadFile): Promise<ArrayBuffer> {
  try {
    return await file.blob.arrayBuffer();
  } catch (error) {
    throw loadErrors.readFailed(displayName(file.path), error instanceof Error ? error.message : undefined);
  }
}

function displayName(path: string): string {
  const normalized = normalizePath(path);
  return normalized.slice(normalized.lastIndexOf('/') + 1) || path;
}

function entryError(error: unknown, archiveName: string): KokoroError {
  if (error instanceof KokoroError) return error;
  if (error instanceof ZipMethodError) return loadErrors.unsupportedMethod(archiveName, error.method);
  const detail = error instanceof Error ? error.message : String(error);
  return loadErrors.corrupt(archiveName, detail);
}

async function addZip(ctx: Context, buffer: ArrayBuffer, archiveName: string, prefix: string, depth: number): Promise<void> {
  let source: ZipSource;
  try {
    source = await ctx.openZip(buffer);
  } catch (error) {
    if (error instanceof ZipFormatError) throw loadErrors.corrupt(archiveName, error.message);
    throw entryError(error, archiveName);
  }
  ctx.sources.push(source);

  const files = source.entries.filter((e) => !e.isDirectory);
  const unpacked = files.reduce((sum, e) => sum + e.uncompressedSize, 0);
  if (unpacked > MAX_UNPACKED_BYTES) throw loadErrors.tooLarge(archiveName, unpacked);
  if (files.length > 0 && files.every((e) => e.encrypted)) throw loadErrors.encrypted(archiveName);

  const decision: EncodingDecision = detectArchiveEncoding(
    files.map((e) => ({ bytes: e.nameBytes, utf8Flag: e.utf8Flag, unicodePath: e.unicodePath })),
  );
  if (!decision.confident) {
    ctx.notes.push({
      kind: 'encoding',
      message: `Some file names in ${archiveName} use an unknown encoding; textures are matched by position in the folder instead.`,
    });
  }

  let encryptedCount = 0;
  for (const record of files) {
    const name = decodeZipName({ bytes: record.nameBytes, utf8Flag: record.utf8Flag, unicodePath: record.unicodePath }, decision);
    const path = prefix ? joinPath(prefix, name) : name;
    if (record.encrypted) encryptedCount++;
    const read = (): Promise<Uint8Array> => readEntry(source, record, archiveName);

    if (extname(path) === 'zip' && depth < NESTED_ZIP_LIMIT && !record.encrypted) {
      const nested = await read();
      const nestedPrefix = joinPath(dirname(path), stem(path));
      ctx.notes.push({ kind: 'nested-zip', message: `Opened ${displayName(path)} inside ${archiveName}.` });
      await addZip(ctx, nested.buffer as ArrayBuffer, displayName(path), nestedPrefix, depth + 1);
      continue;
    }
    ctx.vfs.add(path, record.uncompressedSize, archiveName, read);
  }
  if (encryptedCount > 0) {
    ctx.notes.push({
      kind: 'encrypted-entries',
      message: `${encryptedCount} password-protected file${encryptedCount === 1 ? ' was' : 's were'} skipped in ${archiveName}.`,
    });
  }
}

async function readEntry(source: ZipSource, record: ZipEntryRecord, archiveName: string): Promise<Uint8Array> {
  if (record.encrypted) throw loadErrors.encrypted(archiveName);
  try {
    return await source.read(record);
  } catch (error) {
    throw entryError(error, archiveName);
  }
}

/**
 * Turns whatever was uploaded into one virtual file system: zips (and one level of
 * zips inside zips) are listed without unpacking; loose files are added as they are.
 */
export async function openUpload(files: readonly UploadFile[], openZip: ZipOpener): Promise<OpenedUpload> {
  if (files.length === 0) throw loadErrors.emptyUpload();
  const ctx: Context = { vfs: new Vfs(), notes: [], sources: [], openZip, deferred: null };
  const close = (): void => {
    for (const s of ctx.sources) s.close();
  };
  let uploadBytes = 0;

  try {
    for (const file of files) {
      uploadBytes += file.blob.size;
      const head = new Uint8Array(await readBlobHead(file));
      const kind = sniffBytes(head);
      const name = displayName(file.path);
      if (kind === 'zip' || (kind === 'unknown' && extname(file.path) === 'zip')) {
        await addZip(ctx, await readBlob(file), name, '', 0);
        continue;
      }
      if (kind === 'rar' || kind === '7z' || kind === 'gzip') {
        ctx.deferred ??= kind === 'rar' ? loadErrors.rar(name) : kind === '7z' ? loadErrors.sevenZip(name) : loadErrors.gzip(name);
        ctx.notes.push({ kind: 'skipped-archive', message: `${name} was skipped: only .zip archives can be opened.` });
        continue;
      }
      ctx.vfs.add(file.path, file.blob.size, 'files', async () => new Uint8Array(await readBlob(file)));
    }
  } catch (error) {
    close();
    throw error;
  }

  const hasModel = ctx.vfs.withExtension('pmx', 'pmd').length > 0;
  if (!hasModel && ctx.deferred) {
    close();
    throw ctx.deferred;
  }
  return { vfs: ctx.vfs, notes: ctx.notes, uploadBytes, close };
}

async function readBlobHead(file: UploadFile): Promise<ArrayBuffer> {
  try {
    return await file.blob.slice(0, 32).arrayBuffer();
  } catch (error) {
    throw loadErrors.readFailed(displayName(file.path), error instanceof Error ? error.message : undefined);
  }
}

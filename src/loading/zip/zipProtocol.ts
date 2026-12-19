import { ZipFormatError, ZipMethodError, type ZipEntryRecord } from './zipReader';

/** Messages between the main thread and zipWorker.ts. */
export type ZipWorkerRequest =
  | { readonly type: 'open'; readonly id: number; readonly buffer: ArrayBuffer }
  | { readonly type: 'read'; readonly id: number; readonly index: number };

export type ZipWorkerFailure =
  | { readonly kind: 'format'; readonly message: string }
  | { readonly kind: 'method'; readonly method: number }
  | { readonly kind: 'other'; readonly message: string };

export type ZipWorkerResponse =
  | { readonly type: 'opened'; readonly id: number; readonly entries: ZipEntryRecord[] }
  | { readonly type: 'data'; readonly id: number; readonly bytes: Uint8Array }
  | { readonly type: 'error'; readonly id: number; readonly failure: ZipWorkerFailure };

export function describeFailure(error: unknown): ZipWorkerFailure {
  if (error instanceof ZipMethodError) return { kind: 'method', method: error.method };
  if (error instanceof ZipFormatError) return { kind: 'format', message: error.message };
  return { kind: 'other', message: error instanceof Error ? error.message : String(error) };
}

export function failureToError(failure: ZipWorkerFailure): Error {
  switch (failure.kind) {
    case 'method':
      return new ZipMethodError(failure.method);
    case 'format':
      return new ZipFormatError(failure.message);
    case 'other':
      return new Error(failure.message);
  }
}

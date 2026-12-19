/**
 * Every failure a person can hit while loading a model, written for people.
 * `title` is the headline, `hint` always says what to do next, `detail` is optional
 * technical context shown under "Details".
 */
export type LoadErrorCode =
  | 'EMPTY_UPLOAD'
  | 'READ_FAILED'
  | 'ARCHIVE_RAR'
  | 'ARCHIVE_7Z'
  | 'ARCHIVE_GZIP'
  | 'ZIP_ENCRYPTED'
  | 'ZIP_CORRUPT'
  | 'ZIP_UNSUPPORTED_METHOD'
  | 'ZIP_TOO_LARGE'
  | 'NO_MODEL'
  | 'MOTION_ONLY'
  | 'MODEL_CORRUPT'
  | 'WEBGL_UNAVAILABLE'
  | 'UNKNOWN';

export class KokoroError extends Error {
  readonly code: LoadErrorCode;
  readonly title: string;
  readonly hint: string;
  readonly detail: string | undefined;

  constructor(code: LoadErrorCode, title: string, hint: string, detail?: string) {
    super(`${title}. ${hint}`);
    this.name = 'KokoroError';
    this.code = code;
    this.title = title;
    this.hint = hint;
    this.detail = detail;
  }
}

const ZIP_METHOD_NAMES: Record<number, string> = {
  1: 'Shrink',
  6: 'Implode',
  9: 'Deflate64',
  12: 'BZIP2',
  14: 'LZMA',
  93: 'Zstandard',
  95: 'XZ',
  98: 'PPMd',
  99: 'AES encryption',
};

export function zipMethodName(method: number): string {
  return ZIP_METHOD_NAMES[method] ?? `method ${method}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const archiveHint =
  'KOKORO opens .zip files. Extract it with an archive app, then upload the extracted files or a re-zipped folder.';

export const loadErrors = {
  emptyUpload: () => new KokoroError('EMPTY_UPLOAD', 'Nothing to load', 'The upload was empty. Choose a .zip or the model’s files.'),
  readFailed: (file: string, detail?: string) =>
    new KokoroError(
      'READ_FAILED',
      'The file couldn’t be read',
      `Your browser couldn’t open ${file}. If it lives in iCloud or another cloud drive, let it finish downloading and try again.`,
      detail,
    ),
  rar: (file: string) => new KokoroError('ARCHIVE_RAR', `${file} is a RAR archive`, archiveHint),
  sevenZip: (file: string) => new KokoroError('ARCHIVE_7Z', `${file} is a 7-Zip archive`, archiveHint),
  gzip: (file: string) => new KokoroError('ARCHIVE_GZIP', `${file} is a .gz archive`, archiveHint),
  encrypted: (file: string) =>
    new KokoroError('ZIP_ENCRYPTED', 'This zip is password-protected', `Extract ${file} with its password first, then upload the files.`),
  corrupt: (file: string, detail?: string) =>
    new KokoroError('ZIP_CORRUPT', 'This zip seems damaged', `${file} couldn’t be read to the end. Try downloading it again.`, detail),
  unsupportedMethod: (file: string, method: number) =>
    new KokoroError(
      'ZIP_UNSUPPORTED_METHOD',
      'This zip uses an unusual compression method',
      `${file} uses ${zipMethodName(method)}. Re-zip the folder with standard settings and try again.`,
    ),
  tooLarge: (file: string, bytes: number) =>
    new KokoroError(
      'ZIP_TOO_LARGE',
      'That archive is very large',
      `${file} would unpack to ${formatBytes(bytes)}, more than a tablet can comfortably hold. Upload just the model’s folder.`,
    ),
  noModel: (summary: string) =>
    new KokoroError('NO_MODEL', 'No model found', `I couldn’t find a .pmx or .pmd file in this upload. Found: ${summary}.`),
  motionOnly: () =>
    new KokoroError('MOTION_ONLY', 'That’s a motion file', 'Load a model first. Motions (.vmd) can be added once she’s here.'),
  modelCorrupt: (file: string, detail?: string) =>
    new KokoroError(
      'MODEL_CORRUPT',
      'The model file looks damaged',
      `${file} ends early or contains unexpected data. Try downloading the model again.`,
      detail,
    ),
  webglUnavailable: (detail?: string) =>
    new KokoroError(
      'WEBGL_UNAVAILABLE',
      '3D graphics aren’t available',
      'This browser couldn’t start WebGL. Try updating it, or turn off low-power mode and reload.',
      detail,
    ),
  unknown: (detail?: string) =>
    new KokoroError('UNKNOWN', 'Something went wrong while loading', 'Try again. If it keeps happening, try another copy of the model.', detail),
};

export function asKokoroError(error: unknown): KokoroError {
  if (error instanceof KokoroError) return error;
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return loadErrors.unknown(detail);
}

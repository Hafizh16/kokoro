import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { readImageSize } from './imageSize';
import { extname } from './paths';
import { imageMimeType, sniffBytes } from './sniff';

export interface PreparedTexture {
  readonly blob: Blob;
  readonly downscaled: boolean;
  readonly transcoded: boolean;
}

/** Formats whose pixels a browser decodes itself, so we may resize them. */
const RESIZABLE = new Set(['png', 'jpeg', 'gif', 'webp']);

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function canvasToPng(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG encoding failed'));
    }, 'image/png');
  });
}

function context2d(canvas: OffscreenCanvas | HTMLCanvasElement): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  const ctx = canvas instanceof HTMLCanvasElement ? canvas.getContext('2d') : canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return ctx;
}

/** TGA data under a non-.tga name: the loader decodes by the referenced name, so re-encode as PNG. */
async function tgaToPng(bytes: Uint8Array): Promise<Blob> {
  // parse() returns plain texture data (rows top to bottom), not the DataTexture its types claim.
  const parsed = new TGALoader().parse(copyToArrayBuffer(bytes)) as unknown as { data: Uint8Array; width: number; height: number };
  const canvas = createCanvas(parsed.width, parsed.height);
  const pixels = new Uint8ClampedArray(parsed.width * parsed.height * 4);
  pixels.set(parsed.data.subarray(0, pixels.length));
  context2d(canvas).putImageData(new ImageData(pixels, parsed.width, parsed.height), 0, 0);
  return canvasToPng(canvas);
}

async function downscale(blob: Blob, width: number, height: number, limit: number): Promise<Blob> {
  const scale = limit / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const bitmap = await createImageBitmap(blob, {
    resizeWidth: w,
    resizeHeight: h,
    resizeQuality: 'high',
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    const canvas = createCanvas(w, h);
    context2d(canvas).drawImage(bitmap, 0, 0);
    return await canvasToPng(canvas);
  } finally {
    bitmap.close();
  }
}

/**
 * Wraps a texture file's bytes in a Blob the loader can decode: the MIME type comes
 * from the magic bytes (MMD extensions lie), TGA data hiding under another extension
 * is transcoded, and textures larger than the GPU limit are downscaled once.
 */
export async function prepareTexture(
  bytes: Uint8Array,
  filePath: string,
  reference: string,
  maxSize: number,
): Promise<PreparedTexture> {
  const kind = sniffBytes(bytes.subarray(0, 32));
  const fileExt = extname(filePath);
  const isTga = kind === 'unknown' && fileExt === 'tga';

  if (isTga) {
    // The loader decodes TGA itself when the reference says .tga; otherwise it would
    // hand the bytes to the browser, which can't read TGA.
    if (extname(reference) === 'tga') return { blob: new Blob([copyToArrayBuffer(bytes)]), downscaled: false, transcoded: false };
    return { blob: await tgaToPng(bytes), downscaled: false, transcoded: true };
  }

  const blob = new Blob([copyToArrayBuffer(bytes)], { type: imageMimeType(kind) ?? 'application/octet-stream' });
  if (!RESIZABLE.has(kind)) return { blob, downscaled: false, transcoded: false };
  const size = readImageSize(bytes, fileExt);
  if (!size || Math.max(size.width, size.height) <= maxSize) return { blob, downscaled: false, transcoded: false };
  try {
    return { blob: await downscale(blob, size.width, size.height, maxSize), downscaled: true, transcoded: false };
  } catch {
    return { blob, downscaled: false, transcoded: false };
  }
}

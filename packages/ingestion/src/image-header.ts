import { INGESTION_LIMITS } from './limits';

export type SupportedImageType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ImageHeader {
  mimeType: SupportedImageType;
  width: number;
  height: number;
  /** EXIF orientation (1-8) for JPEG when present. */
  orientation?: number;
}

export class ImageValidationError extends Error {
  constructor(
    readonly code:
      | 'UNSUPPORTED_TYPE'
      | 'MALFORMED'
      | 'TOO_LARGE_BYTES'
      | 'TOO_LARGE_DIMENSION'
      | 'TOO_MANY_PIXELS',
    message: string,
  ) {
    super(message);
    this.name = 'ImageValidationError';
  }
}

const u16be = (b: Uint8Array, o: number) => ((b[o]! << 8) | b[o + 1]!) >>> 0;
const u16le = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8)) >>> 0;
const u24le = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16)) >>> 0;
const u32be = (b: Uint8Array, o: number) =>
  ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;

/**
 * Reads image dimensions from the file header without decoding pixels, so oversized and
 * decompression-bomb images are refused before any decoder allocates memory. The type is taken
 * from the magic bytes, never from the file name or the browser-reported MIME type.
 */
export function readImageHeader(bytes: Uint8Array): ImageHeader {
  if (bytes.length < 16)
    throw new ImageValidationError('MALFORMED', 'File is too short to be an image.');
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (bytes.length < 24 || String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') {
      throw new ImageValidationError('MALFORMED', 'PNG header is missing.');
    }
    return { mimeType: 'image/png', width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let o = 2;
    let orientation: number | undefined;
    while (o + 9 < bytes.length) {
      if (bytes[o] !== 0xff) {
        o++;
        continue;
      }
      const marker = bytes[o + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        o += 2;
        continue;
      }
      const len = u16be(bytes, o + 2);
      if (len < 2) break;
      if (marker === 0xe1 && orientation === undefined)
        orientation = readExifOrientation(bytes, o + 4, len - 2);
      // SOF0-SOF15 except DHT (C4), JPG (C8), DAC (CC)
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return {
          mimeType: 'image/jpeg',
          height: u16be(bytes, o + 5),
          width: u16be(bytes, o + 7),
          ...(orientation ? { orientation } : {}),
        };
      }
      o += 2 + len;
    }
    throw new ImageValidationError('MALFORMED', 'JPEG frame header not found.');
  }
  // WebP (RIFF....WEBP)
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  ) {
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return { mimeType: 'image/webp', width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      return {
        mimeType: 'image/webp',
        width: u16le(bytes, 26) & 0x3fff,
        height: u16le(bytes, 28) & 0x3fff,
      };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const b0 = bytes[21]!;
      const b1 = bytes[22]!;
      const b2 = bytes[23]!;
      const b3 = bytes[24]!;
      return {
        mimeType: 'image/webp',
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    throw new ImageValidationError('MALFORMED', 'WebP header is not recognized.');
  }
  throw new ImageValidationError(
    'UNSUPPORTED_TYPE',
    'Only PNG, JPEG and WebP images are supported.',
  );
}

function readExifOrientation(b: Uint8Array, start: number, length: number): number | undefined {
  if (String.fromCharCode(...b.slice(start, start + 4)) !== 'Exif') return undefined;
  const tiff = start + 6;
  if (tiff + 8 > b.length) return undefined;
  const little = b[tiff] === 0x49;
  const r16 = (o: number) => (little ? u16le(b, o) : u16be(b, o));
  const r32 = (o: number) =>
    little ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : u32be(b, o);
  const ifd = tiff + r32(tiff + 4);
  if (ifd + 2 > start + length || ifd + 2 > b.length) return undefined;
  const count = r16(ifd);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > b.length) return undefined;
    if (r16(e) === 0x0112) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : undefined;
    }
  }
  return undefined;
}

/** Applies the image limits to a header and the file size. */
export function validateImage(bytes: Uint8Array, limits = INGESTION_LIMITS): ImageHeader {
  if (bytes.length > limits.imageMaxBytes) {
    throw new ImageValidationError(
      'TOO_LARGE_BYTES',
      `Image is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is ${limits.imageMaxBytes / 1048576} MB.`,
    );
  }
  const header = readImageHeader(bytes);
  if (header.width < 1 || header.height < 1)
    throw new ImageValidationError('MALFORMED', 'Image has no pixels.');
  if (header.width > limits.imageMaxDimension || header.height > limits.imageMaxDimension) {
    throw new ImageValidationError(
      'TOO_LARGE_DIMENSION',
      `Image is ${header.width}x${header.height}; each side may be at most ${limits.imageMaxDimension} pixels.`,
    );
  }
  if (header.width * header.height > limits.imageMaxPixels) {
    throw new ImageValidationError(
      'TOO_MANY_PIXELS',
      `Image has ${header.width * header.height} pixels; the limit is ${limits.imageMaxPixels}.`,
    );
  }
  return header;
}

export type ImageDimensions = {
  readonly width: number;
  readonly height: number;
};

const MAX_DIMENSION = 65_536;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const VP8_FRAME_SYNC = [0x9d, 0x01, 0x2a] as const;

const validDimensions = (width: number, height: number): ImageDimensions | null =>
  width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION
    ? { width, height }
    : null;

export const matchesBytes = (
  bytes: Uint8Array,
  offset: number,
  expected: ArrayLike<number>,
): boolean => {
  if (offset + expected.length > bytes.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected[index]) return false;
  }
  return true;
};

export const matchesAscii = (bytes: Uint8Array, offset: number, text: string): boolean =>
  matchesBytes(bytes, offset, Buffer.from(text));

const readPngDimensions = (bytes: Buffer): ImageDimensions | null => {
  if (bytes.length < 24) return null;
  if (!matchesBytes(bytes, 0, PNG_SIGNATURE) || !matchesAscii(bytes, 12, "IHDR")) {
    return null;
  }
  return validDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
};

const readGifDimensions = (bytes: Buffer): ImageDimensions | null => {
  if (bytes.length < 10) return null;
  if (!matchesAscii(bytes, 0, "GIF87a") && !matchesAscii(bytes, 0, "GIF89a")) {
    return null;
  }
  return validDimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
};

const readWebpDimensions = (bytes: Buffer): ImageDimensions | null => {
  if (bytes.length < 25) return null;
  if (!matchesAscii(bytes, 0, "RIFF") || !matchesAscii(bytes, 8, "WEBP")) {
    return null;
  }
  if (matchesAscii(bytes, 12, "VP8 ")) {
    if (bytes.length < 30 || !matchesBytes(bytes, 23, VP8_FRAME_SYNC)) return null;
    return validDimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  }
  if (matchesAscii(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return validDimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (matchesAscii(bytes, 12, "VP8X")) {
    if (bytes.length < 30) return null;
    return validDimensions(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
  }
  return null;
};

const isJpegSofMarker = (marker: number): boolean =>
  (marker >= 0xc0 && marker <= 0xc3) ||
  (marker >= 0xc5 && marker <= 0xc7) ||
  (marker >= 0xc9 && marker <= 0xcb) ||
  (marker >= 0xcd && marker <= 0xcf);

const readJpegDimensions = (bytes: Buffer): ImageDimensions | null => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    const marker = bytes[offset];
    if (marker === undefined) return null;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) return null;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    if (isJpegSofMarker(marker)) {
      if (segmentLength < 7) return null;
      return validDimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    }
    offset += segmentLength;
  }
  return null;
};

/**
 * Reads pixel dimensions from PNG, JPEG, GIF, or WebP headers without decoding image data.
 * Returns null when the header is missing, truncated, or unsupported.
 */
export const readImageDimensions = (bytes: Uint8Array): ImageDimensions | null => {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    readPngDimensions(buffer) ??
    readJpegDimensions(buffer) ??
    readGifDimensions(buffer) ??
    readWebpDimensions(buffer)
  );
};

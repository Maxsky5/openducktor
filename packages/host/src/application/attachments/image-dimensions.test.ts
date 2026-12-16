import { describe, expect, test } from "bun:test";
import { readImageDimensions } from "./image-dimensions";

const pngHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
};

const gifHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
};

const jpegHeader = (width: number, height: number, marker = 0xc0): Uint8Array => {
  // SOI + APP0 (length 4) + SOF segment (length 11)
  const bytes = new Uint8Array(21);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00], 0);
  bytes.set([0xff, marker, 0x00, 0x0b, 0x08], 8);
  const view = new DataView(bytes.buffer);
  view.setUint16(13, height, false);
  view.setUint16(15, width, false);
  return bytes;
};

const webpVp8Header = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x20], 12);
  bytes.set([0x9d, 0x01, 0x2a], 23);
  const view = new DataView(bytes.buffer);
  view.setUint16(26, width, true);
  view.setUint16(28, height, true);
  return bytes;
};

const webpVp8lHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(25);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
  bytes[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  new DataView(bytes.buffer).setUint32(21, bits >>> 0, true);
  return bytes;
};

const webpVp8xHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
};

describe("readImageDimensions", () => {
  test.each([
    ["PNG", pngHeader(1280, 720), { width: 1280, height: 720 }],
    ["GIF89a", gifHeader(640, 480), { width: 640, height: 480 }],
    ["JPEG baseline SOF0", jpegHeader(1920, 1080, 0xc0), { width: 1920, height: 1080 }],
    ["JPEG progressive SOF2", jpegHeader(800, 600, 0xc2), { width: 800, height: 600 }],
    ["WebP VP8", webpVp8Header(1024, 768), { width: 1024, height: 768 }],
    ["WebP VP8L", webpVp8lHeader(390, 844), { width: 390, height: 844 }],
    ["WebP VP8X", webpVp8xHeader(2560, 1440), { width: 2560, height: 1440 }],
  ])("parses %s dimensions from header bytes", (_label, bytes, expected) => {
    expect(readImageDimensions(bytes)).toEqual(expected);
  });

  test("returns null for truncated, zero-sized, or unknown headers", () => {
    expect(readImageDimensions(new Uint8Array())).toBeNull();
    expect(readImageDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(readImageDimensions(pngHeader(0, 100))).toBeNull();
    expect(readImageDimensions(new TextEncoder().encode("<svg></svg>"))).toBeNull();
  });
});

import { describe, expect, test } from "bun:test";
import { buildToolResultImageContent } from "./tool-result-images";

const TINY_PNG = "iVBORw0KGgo=";

describe("buildToolResultImageContent", () => {
  test("keeps raster images as data URIs and drops non-raster formats such as SVG", () => {
    expect(
      buildToolResultImageContent({
        text: "Captured view",
        images: [
          { mimeType: "image/svg+xml", dataBase64: "PHN2Zz48L3N2Zz4=" },
          { mimeType: "IMAGE/PNG", dataBase64: `data:image/png;base64,${TINY_PNG}` },
          { mimeType: "image/webp", dataBase64: TINY_PNG },
        ],
      }),
    ).toEqual([
      { kind: "text", text: "Captured view" },
      {
        kind: "file",
        file: {
          downloadUri: `data:image/png;base64,${TINY_PNG}`,
          mime: "image/png",
          name: "Image 1",
        },
      },
      {
        kind: "file",
        file: {
          downloadUri: `data:image/webp;base64,${TINY_PNG}`,
          mime: "image/webp",
          name: "Image 2",
        },
      },
    ]);
  });

  test("omits inline base64 images only for browser tools whose output names a saved screenshot", () => {
    const text = "Screenshot of the page viewport. Saved to file:///tmp/shot.png.";
    expect(
      buildToolResultImageContent({
        text,
        images: [{ mimeType: "image/png", dataBase64: TINY_PNG }],
        isBrowserTool: true,
      }),
    ).toBeUndefined();

    expect(
      buildToolResultImageContent({
        text,
        images: [{ mimeType: "image/png", dataBase64: TINY_PNG }],
      }),
    ).toEqual([
      { kind: "text", text },
      {
        kind: "file",
        file: {
          downloadUri: `data:image/png;base64,${TINY_PNG}`,
          mime: "image/png",
          name: "Image 1",
        },
      },
    ]);
  });

  test("reports explicit unavailability when images exceed count, per-image, or total byte limits", () => {
    const many = Array.from({ length: 10 }, () => ({
      mimeType: "image/png",
      dataBase64: TINY_PNG,
    }));
    const capped = buildToolResultImageContent({ text: null, images: many });
    expect(capped).toHaveLength(9);
    expect(capped?.at(-1)).toEqual({
      kind: "file",
      file: {
        mime: "image/png",
        name: "Image 9",
        unavailableReason: "Only the first 8 images from one tool call are shown inline.",
      },
    });

    const oversizeBase64 = "A".repeat(Math.ceil(((10 * 1024 * 1024 + 4) * 4) / 3));
    const oversized = buildToolResultImageContent({
      text: null,
      images: [{ mimeType: "image/png", dataBase64: oversizeBase64 }],
    });
    expect(oversized).toEqual([
      {
        kind: "file",
        file: {
          mime: "image/png",
          name: "Image 1",
          unavailableReason: "Image exceeds the 10 MB inline preview limit.",
        },
      },
    ]);

    const sixMbBase64 = "A".repeat(Math.ceil((6 * 1024 * 1024 * 4) / 3));
    const totalExceeded = buildToolResultImageContent({
      text: null,
      images: [
        { mimeType: "image/png", dataBase64: sixMbBase64 },
        { mimeType: "image/png", dataBase64: sixMbBase64 },
        { mimeType: "image/png", dataBase64: sixMbBase64 },
      ],
    });
    expect(totalExceeded).toHaveLength(3);
    expect(totalExceeded?.[2]).toEqual({
      kind: "file",
      file: {
        mime: "image/png",
        name: "Image 3",
        unavailableReason: "Tool call images exceed the 16 MB inline preview limit.",
      },
    });
  });
});

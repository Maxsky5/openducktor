import { describe, expect, test } from "bun:test";
import { testTaskDescriptionImageRemoval } from "@openducktor/frontend-core/test-support/task-description-image-removal-cases";
import {
  collectDescriptionAssetIds,
  insertAtCursor,
  removeDescriptionAssetImages,
  taskImageMarkdown,
} from "./description-assets";

const ASSET = "0b9f6a52-5c1e-4c2b-9d43-2a6b3f1d7e10";
const OTHER = "6f1e2d3c-4b5a-4968-8776-655443322110";

describe("description assets", () => {
  test("collects inline and reference task images with the shared rules", () => {
    const ids = collectDescriptionAssetIds(
      `Intro\n\n![shot](odt-asset:${ASSET})\n\n![ref][img]\n\n[img]: odt-asset:${OTHER}\n\n![web](https://example.com/a.png)`,
    );
    expect([...ids].sort()).toEqual([ASSET, OTHER].sort());
  });

  test("finds no task image in a description without an asset URI", () => {
    expect(
      collectDescriptionAssetIds("Intro\n\n![web](https://example.com/a.png)\n\n- a list"),
    ).toEqual(new Set());
  });

  test("writes the Markdown of a staged image without breaking the alt text", () => {
    expect(taskImageMarkdown("screen [1].png", ASSET)).toBe(`![screen 1.png](odt-asset:${ASSET})`);
  });

  test("inserts an image on its own lines at the cursor", () => {
    expect(insertAtCursor("Line one", 8, "![a](odt-asset:x)")).toEqual({
      text: "Line one\n\n![a](odt-asset:x)\n",
      cursor: 28,
    });
    expect(insertAtCursor("", 0, "![a](odt-asset:x)").text).toBe("![a](odt-asset:x)\n");
  });
});

describe("removeDescriptionAssetImages", () => {
  testTaskDescriptionImageRemoval(removeDescriptionAssetImages, collectDescriptionAssetIds);
});

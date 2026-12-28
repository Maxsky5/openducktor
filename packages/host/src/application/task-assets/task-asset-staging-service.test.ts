import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createNodeTaskAssetFilePort } from "../../adapters/task-assets/filesystem-task-asset-file-port";
import { createTaskAssetStagingService } from "./task-asset-staging-service";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAQP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCQAo//2Q==",
  "base64",
);
// The EXIF segment of a camera photo holds a complete JPEG thumbnail with its own end marker.
const JPEG_WITH_THUMBNAIL = Buffer.concat([
  JPEG.subarray(0, 2),
  Buffer.from([0xff, 0xe1, (JPEG.length + 2) >> 8, (JPEG.length + 2) & 0xff]),
  JPEG,
  JPEG.subarray(2),
]);
const GIF = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
// The comment holds ";", which is also the end marker of a GIF.
const GIF_WITH_COMMENT = Buffer.concat([
  GIF.subarray(0, 19),
  Buffer.from([0x21, 0xfe, 1, 0x3b, 0]),
  GIF.subarray(19),
]);
const WEBP = Buffer.from(
  "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=",
  "base64",
);

const cleanups = new Set<() => Promise<void>>();

afterEach(async () => {
  await Promise.all(Array.from(cleanups, (cleanup) => cleanup()));
  cleanups.clear();
});

const createHarness = async () => {
  const configDir = await mkdtemp(path.join(tmpdir(), "odt-task-assets-"));
  cleanups.add(() => rm(configDir, { force: true, recursive: true }));
  const filePort = createNodeTaskAssetFilePort({ configDir, configDirScope: "test" });
  return { filePort, service: createTaskAssetStagingService(filePort) };
};

describe("task asset staging", () => {
  test("sniffs and stages an approved image without returning a path", async () => {
    const { service } = await createHarness();
    const result = await Effect.runPromise(
      service.stage({
        workspaceId: "workspace-1",
        scope: "description",
        originalName: "../diagram.png",
        declaredMediaType: "image/png",
        bytesBase64: PNG_BASE64,
      }),
    );

    expect(result).toMatchObject({
      scope: "description",
      originalName: "diagram.png",
      verifiedMediaType: "image/png",
      byteSize: Buffer.from(PNG_BASE64, "base64").byteLength,
    });
    expect(result).not.toHaveProperty("path");
    expect(result).not.toHaveProperty("url");
  });

  test("rejects SVG, declared MIME spoofing, truncated images, and oversize files", async () => {
    const { service } = await createHarness();
    const common = {
      workspaceId: "workspace-1",
      scope: "description" as const,
      originalName: "image.png",
    };

    await expect(
      Effect.runPromise(
        service.stage({
          ...common,
          declaredMediaType: "image/png",
          bytesBase64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64"),
        }),
      ),
    ).rejects.toThrow("PNG, JPEG, WebP, or GIF");
    await expect(
      Effect.runPromise(
        service.stage({
          ...common,
          declaredMediaType: "image/jpeg",
          bytesBase64: PNG_BASE64,
        }),
      ),
    ).rejects.toThrow("does not match");
    await expect(
      Effect.runPromise(
        service.stage({
          ...common,
          declaredMediaType: "image/png",
          bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64"),
        }),
      ),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        service.stage({
          ...common,
          declaredMediaType: "image/png",
          bytesBase64: Buffer.concat([
            Buffer.from(PNG_BASE64, "base64"),
            Buffer.alloc(10 * 1024 * 1024),
          ]).toString("base64"),
        }),
      ),
    ).rejects.toThrow("10 MiB");
  });

  test.each([
    ["image/png", Buffer.from(PNG_BASE64, "base64")],
    ["image/jpeg", JPEG_WITH_THUMBNAIL],
    ["image/gif", GIF_WITH_COMMENT],
    ["image/webp", WEBP],
  ] as const)(
    "stages a complete %s with data after its end and rejects a truncated one",
    async (declaredMediaType, image) => {
      const { service } = await createHarness();
      const stage = (bytes: Buffer) =>
        Effect.runPromise(
          service.stage({
            workspaceId: "workspace-1",
            scope: "description",
            originalName: "image",
            declaredMediaType,
            bytesBase64: bytes.toString("base64"),
          }),
        );

      // A Samsung camera writes its own data after the image, and "SEFT" ends that data.
      const withTrailer = Buffer.concat([image, Buffer.from("SEFT")]);
      expect(await stage(withTrailer)).toMatchObject({ byteSize: withTrailer.byteLength });
      await expect(stage(image.subarray(0, -1))).rejects.toThrow("truncated or malformed");
    },
  );

  test("rejects malformed base64 and nonzero padding bits", async () => {
    const { service } = await createHarness();
    const common = {
      workspaceId: "workspace-1",
      scope: "description" as const,
      originalName: "image.png",
      declaredMediaType: "image/png" as const,
    };

    await expect(
      Effect.runPromise(
        service.stage({ ...common, bytesBase64: `${PNG_BASE64.slice(0, -4)}YI!=` }),
      ),
    ).rejects.toThrow("Invalid task asset upload");
    // The changed bits are dropped on decode, so only the strict check rejects this PNG.
    await expect(
      Effect.runPromise(
        service.stage({ ...common, bytesBase64: `${PNG_BASE64.slice(0, -4)}YIJ=` }),
      ),
    ).rejects.toThrow("Task description image data must be valid base64.");
  });

  test("keeps workspace ownership and discard exact", async () => {
    const { service } = await createHarness();
    const staged = await Effect.runPromise(
      service.stage({
        workspaceId: "workspace-1",
        scope: "description",
        originalName: "image.png",
        declaredMediaType: "image/png",
        bytesBase64: PNG_BASE64,
      }),
    );

    await expect(
      Effect.runPromise(
        service.getStagedAssets({ workspaceId: "workspace-2", assetIds: [staged.assetId] }),
      ),
    ).rejects.toThrow("same workspace");
    await Effect.runPromise(
      service.discard({ workspaceId: "workspace-1", assetIds: [staged.assetId] }),
    );
    await expect(
      Effect.runPromise(
        service.getStagedAssets({ workspaceId: "workspace-1", assetIds: [staged.assetId] }),
      ),
    ).rejects.toThrow("not staged");
  });
});

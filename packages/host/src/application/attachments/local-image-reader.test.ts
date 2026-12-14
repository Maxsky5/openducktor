import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LOCAL_IMAGE_MAX_BYTES } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "../../adapters/attachments/local-attachment-adapter";
import { readLocalImage } from "./local-image-reader";

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x02, 0x80, 0x00, 0x00, 0x01, 0xe0,
]);
const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const tempFolder = async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "odt-local-image-"));
  folders.push(folder);
  return folder;
};

const read = (file: string) =>
  Effect.runPromise(
    readLocalImage(createLocalAttachmentAdapter(), { runnerId: TEST_RUNNER_ID, path: file }),
  );

describe("readLocalImage", () => {
  test("reads an image anywhere on the host, returning header dimensions when available", async () => {
    const folder = await tempFolder();
    const file = path.join(folder, "Shot.PNG");
    await writeFile(file, PNG);

    expect(await read(file)).toEqual({
      mediaType: "image/png",
      bytesBase64: Buffer.from(PNG).toString("base64"),
      width: 640,
      height: 480,
    });

    const headerless = path.join(folder, "short.png");
    await writeFile(headerless, PNG_SIG);
    expect(await read(headerless)).toEqual({
      mediaType: "image/png",
      bytesBase64: Buffer.from(PNG_SIG).toString("base64"),
    });
  });

  test("refuses a path that is not an absolute path to a small image file", async () => {
    const folder = await tempFolder();
    const notes = path.join(folder, "notes.txt");
    await writeFile(notes, "hello");
    const folderNamedLikeImage = path.join(folder, "album.png");
    await mkdir(folderNamedLikeImage);
    const large = path.join(folder, "large.png");
    await writeFile(large, PNG);
    await truncate(large, LOCAL_IMAGE_MAX_BYTES + 1);

    await expect(read("shot.png")).rejects.toThrow("Use an absolute path to show the image");
    await expect(read(notes)).rejects.toThrow("is not a PNG, JPEG, GIF, or WebP image.");
    await expect(read(folderNamedLikeImage)).rejects.toThrow("is not a file.");
    await expect(read(large)).rejects.toThrow("is larger than 20 MB");
    await expect(read(path.join(folder, "missing.png"))).rejects.toThrow();
  });
});

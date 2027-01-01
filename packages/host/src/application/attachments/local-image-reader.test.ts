import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LOCAL_IMAGE_MAX_BYTES } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "../../adapters/attachments/local-attachment-adapter";
import { LocalImageUnavailableError, readLocalImage } from "./local-image-reader";
import { HostOperationError } from "../../effect/host-errors";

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

  test.each([
    ["image/png", PNG_SIG],
    ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])],
    ["image/gif", Buffer.from("GIF89a")],
    ["image/webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ")],
  ] as const)(
    "reads %s content from a file with another image extension",
    async (mediaType, bytes) => {
      const file = path.join(
        await tempFolder(),
        mediaType === "image/png" ? "shot.jpg" : "shot.png",
      );
      await writeFile(file, bytes);

      expect(await read(file)).toEqual({
        mediaType,
        bytesBase64: Buffer.from(bytes).toString("base64"),
      });
    },
  );

  test("refuses a path that is not an absolute path to a small image file", async () => {
    const folder = await tempFolder();
    const notes = path.join(folder, "notes.txt");
    await writeFile(notes, "hello");
    const wrongContent = path.join(folder, "notes.png");
    await writeFile(wrongContent, "hello");
    const folderNamedLikeImage = path.join(folder, "album.png");
    await mkdir(folderNamedLikeImage);
    const large = path.join(folder, "large.png");
    await writeFile(large, PNG);
    await truncate(large, LOCAL_IMAGE_MAX_BYTES + 1);

    await expect(read("shot.png")).rejects.toThrow("Use an absolute path to show the image");
    await expect(read(notes)).rejects.toThrow("is not a PNG, JPEG, GIF, or WebP image.");
    await expect(read(wrongContent)).rejects.toThrow("is not a PNG, JPEG, GIF, or WebP image.");
    await expect(read(folderNamedLikeImage)).rejects.toThrow("is not a file.");
    await expect(read(large)).rejects.toThrow("is larger than 20 MB");
    await expect(read(path.join(folder, "missing.png"))).rejects.toBeInstanceOf(
      LocalImageUnavailableError,
    );
  });

  test.each(["ENOENT", "EACCES"])(
    "keeps the distinction between removal and a read failure (%s)",
    async (code) => {
      const error = new HostOperationError({
        operation: "readFile",
        message: "Failed to read",
        cause: { code },
      });
      const result = await Effect.runPromise(
        Effect.flip(
          readLocalImage(
            {
              isAbsolutePath: () => true,
              fileInfo: () => Effect.succeed({ isFile: true, byteSize: 100 }),
              readFile: () => Effect.fail(error),
            },
            { runnerId: TEST_RUNNER_ID, path: "/shot.png" },
          ),
        ),
      );
      if (code === "ENOENT") expect(result).toBeInstanceOf(LocalImageUnavailableError);
      else expect(result).toBe(error);
    },
  );
});

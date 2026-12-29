import { LOCAL_ATTACHMENT_BASE64_CHARACTER_LIMIT } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";
import { createLocalAttachmentService } from "./local-attachment-service";

type FakeLocalAttachmentPortOptions = {
  canonicalizeStageDirectoryError?: Error;
  includeStageDirectory?: boolean;
};
const createFakeLocalAttachmentPort = (options: FakeLocalAttachmentPortOptions = {}) => {
  const attachmentDirectory = "/tmp/openducktor-local-attachments";
  const files = new Map<string, Uint8Array>();
  const directories = new Set(options.includeStageDirectory === false ? [] : [attachmentDirectory]);
  const port: LocalAttachmentPort = {
    stageDirectory() {
      return attachmentDirectory;
    },
    joinPath(...segments) {
      return segments.join("/").replaceAll(/\/+/g, "/");
    },
    relativePath(from, to) {
      if (to === from) {
        return "";
      }
      if (to.startsWith(`${from}/`)) {
        return to.slice(from.length + 1);
      }
      return "../outside";
    },
    fileInfo(path) {
      const file = files.get(path);
      return file
        ? Effect.succeed({ isFile: true, byteSize: file.byteLength })
        : Effect.die(new Error(`missing file fixture: ${path}`));
    },
    readFile(path) {
      const file = files.get(path);
      return file
        ? Effect.succeed(new Uint8Array(file))
        : Effect.die(new Error(`missing file fixture: ${path}`));
    },
    isAbsolutePath(path) {
      return path.startsWith("/");
    },
    canonicalizePath(path) {
      return Effect.tryPromise({
        try: async () => {
          if (path === attachmentDirectory && options.canonicalizeStageDirectoryError) {
            throw options.canonicalizeStageDirectoryError;
          }
          if (!directories.has(path) && !files.has(path)) {
            throw Object.assign(new Error(`missing path fixture: ${path}`), { code: "ENOENT" });
          }
          return path;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    ensureDirectory: (path) =>
      Effect.sync(() => {
        directories.add(path);
      }),
    writeFile: (path, bytes) =>
      Effect.sync(() => {
        files.set(path, bytes);
      }),
  };
  return {
    files,
    port,
  };
};
describe("createLocalAttachmentService", () => {
  test("stages decoded attachment bytes under the staging directory", async () => {
    const { files, port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    const staged = await Effect.runPromise(
      service.stage({
        name: " ../../Preview:%?.png ",
        base64Data: "cHJldmlldy1ieXRlcw==",
      }),
    );
    expect(staged.path).toMatch(
      /^\/tmp\/openducktor-local-attachments\/[0-9a-f-]{36}-_.._Preview___.png$/,
    );
    expect(Buffer.from(files.get(staged.path) ?? []).toString("utf8")).toBe("preview-bytes");
  });
  test("rejects oversized staging payloads before decoding or writing them", async () => {
    const { files, port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);

    await expect(
      Effect.runPromise(
        service.stage({
          name: "brief.pdf",
          base64Data: "A".repeat(LOCAL_ATTACHMENT_BASE64_CHARACTER_LIMIT + 1),
        }),
      ),
    ).rejects.toThrow("Attachment payload exceeds the 32 MiB staging limit.");
    await expect(
      Effect.runPromise(
        service.stage({
          name: "brief.pdf",
          base64Data: "A".repeat(LOCAL_ATTACHMENT_BASE64_CHARACTER_LIMIT),
        }),
      ),
    ).rejects.toThrow("Attachment payload exceeds the 32 MiB staging limit.");
    expect(files.size).toBe(0);
  });
  test("stages exact binary bytes", async () => {
    const { files, port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    const staged = await Effect.runPromise(
      service.stage({ name: "bytes.bin", base64Data: Buffer.from(bytes).toString("base64") }),
    );
    expect(files.get(staged.path)).toEqual(bytes);
  });
  test("rejects malformed base64 and nonzero padding bits without writing", async () => {
    const { files, port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    for (const base64Data of ["YnJpZWY", "YnJ!ZWY=", "YnJp-WY=", "=nJpZWY", "YnJpZWZ="]) {
      await expect(
        Effect.runPromise(service.stage({ name: "brief.pdf", base64Data })),
      ).rejects.toThrow("Failed to decode attachment payload: invalid base64 data");
    }
    expect(files.size).toBe(0);
  });
  test("resolves absolute staged paths and reports missing files without filesystem details", async () => {
    const { files, port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    const staged = await Effect.runPromise(
      service.stage({ name: "brief.pdf", base64Data: "YnJpZWY=" }),
    );
    await expect(Effect.runPromise(service.resolve({ path: staged.path }))).resolves.toEqual({
      path: staged.path,
    });
    files.delete(staged.path);
    const missing = await Effect.runPromise(Effect.flip(service.resolve({ path: staged.path })));
    expect(missing).toMatchObject({
      _tag: "HostValidationError",
      field: "path",
      message: "This attachment cannot be opened.",
      details: { reason: "attachment_unavailable" },
    });
    files.set("/tmp/not-staged.pdf", new Uint8Array());
    const outside = await Effect.runPromise(
      Effect.flip(service.resolve({ path: "/tmp/not-staged.pdf" })),
    );
    expect(outside).toMatchObject({
      message: "Attachment path is not a staged local attachment.",
      details: { reason: "attachment_unavailable" },
    });
  });
  test("reports a missing staging directory as an unavailable attachment", async () => {
    const { port } = createFakeLocalAttachmentPort({ includeStageDirectory: false });
    const service = createLocalAttachmentService(port);

    const failure = await Effect.runPromise(
      Effect.flip(service.resolve({ path: "/tmp/openducktor-local-attachments/old-brief.pdf" })),
    );
    expect(failure).toMatchObject({
      _tag: "HostValidationError",
      field: "path",
      message: "This attachment cannot be opened.",
      details: { reason: "attachment_unavailable" },
    });
  });
  test("keeps staging directory access failures as operation errors", async () => {
    const { port } = createFakeLocalAttachmentPort({
      canonicalizeStageDirectoryError: Object.assign(new Error("permission denied"), {
        code: "EACCES",
      }),
    });
    const service = createLocalAttachmentService(port);

    const failure = await Effect.runPromise(
      Effect.flip(service.resolve({ path: "/tmp/openducktor-local-attachments/brief.pdf" })),
    );
    expect(failure).toMatchObject({
      _tag: "HostOperationError",
      message: "Failed to resolve staged attachment directory: permission denied",
    });
  });
  test("rejects a bare name even when a staged file has that name", async () => {
    const { port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    await Effect.runPromise(service.stage({ name: "brief.pdf", base64Data: "YnJpZWY=" }));
    const error = await Effect.runPromise(Effect.flip(service.resolve({ path: "brief.pdf" })));
    expect(error).toMatchObject({
      _tag: "HostValidationError",
      field: "path",
      details: { reason: "attachment_unavailable" },
    });
  });
  test("rejects blank names, payloads and paths", async () => {
    const { port } = createFakeLocalAttachmentPort();
    const service = createLocalAttachmentService(port);
    await expect(
      Effect.runPromise(service.stage({ name: " ", base64Data: "YnJpZWY=" })),
    ).rejects.toThrow("Attachment name is required.");
    await expect(
      Effect.runPromise(service.stage({ name: "brief.pdf", base64Data: " " })),
    ).rejects.toThrow("Attachment payload is required.");
    await expect(Effect.runPromise(service.resolve({ path: " " }))).rejects.toThrow(
      "Attachment path is required.",
    );
  });
});

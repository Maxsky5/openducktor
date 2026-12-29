import { describe, expect, test } from "bun:test";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { localImageResourceQueryOptions } from "@/rich-content/images/local-image-query";
import type { LocalFileSystem } from "./local-file-system";
import { createResourceFiles, watchResourceFileRemoval } from "./resource-files";

const createMemoryFileSystem = () => {
  const files = new Map<string, string>();
  const fileSystem: LocalFileSystem = {
    draftUri: (digest) => digest,
    saveDraft: async () => {},
    removeDraft: async () => {},
    cacheUri: (parts) => `file:///cache/${parts.join("/")}`,
    createDirectory: () => {},
    createFile: (uri) => {
      files.set(uri, "");
    },
    removeFile: (uri) => {
      files.delete(uri);
    },
    removeDirectory: (uri) => {
      for (const existing of files.keys()) {
        if (existing.startsWith(`${uri}/`)) files.delete(existing);
      }
    },
    size: (uri) => files.get(uri)?.length ?? 0,
    readText: async (uri) => files.get(uri) ?? "",
    readBase64: async (uri) => files.get(uri) ?? "",
    readBytes: async (uri) => new TextEncoder().encode(files.get(uri) ?? ""),
    writeBytes: async (uri, bytes) => {
      files.set(uri, new TextDecoder().decode(bytes));
    },
    writeBase64: async (uri, base64, append) => {
      files.set(uri, append ? `${files.get(uri) ?? ""}${base64}` : base64);
    },
    appendBytes: async (uri, bytes) => {
      files.set(uri, `${files.get(uri) ?? ""}${new TextDecoder().decode(bytes)}`);
    },
  };
  return { fileSystem, files };
};

describe("resource-files shared copies", () => {
  test("keeps only the copy of the latest share", () => {
    const memory = createMemoryFileSystem();
    const files = createResourceFiles(1, memory.fileSystem);
    const first = files.createPartFile("report.pdf");
    const second = files.createPartFile("notes.txt");

    files.replaceSharedCopy(first.uri);
    files.replaceSharedCopy(second.uri);

    expect(memory.files.has(first.uri)).toBe(false);
    expect(memory.files.has(second.uri)).toBe(true);
  });
});

describe("resource-files retention", () => {
  test("keeps a retained mobile local-image file on disk across workspace refresh replacement until released", async () => {
    const memory = createMemoryFileSystem();
    const files = createResourceFiles(1, memory.fileSystem);
    let readCount = 0;
    const connection = createTestClientConnection({
      client: {
        localImageRead: async () => {
          readCount += 1;
          return {
            mediaType: "image/png",
            bytesBase64: readCount === 1 ? "FIRST" : "SECOND",
            width: 800,
            height: 600,
          };
        },
      },
    });
    const stop = watchResourceFileRemoval(connection.queryClient, files);
    const options = localImageResourceQueryOptions(
      files,
      connection.host,
      TEST_RUNNER_ID,
      "/repo/screens/shot.png",
    );

    try {
      const first = await connection.queryClient.fetchQuery(options);
      expect(memory.files.get(first.uri)).toBe("FIRST");

      const releaseFirst = files.retain(first.uri);
      const releaseOverlap = files.retain(first.uri);

      await refreshWorkspaceFileQueries(
        connection.queryClient,
        TEST_RUNNER_ID,
        "/repo",
        "incremental",
      );
      const second = await connection.queryClient.fetchQuery(options);
      expect(second.uri).not.toBe(first.uri);
      expect(memory.files.get(second.uri)).toBe("SECOND");

      // Both retainers keep the replaced file readable for an open gallery session.
      expect(memory.files.get(first.uri)).toBe("FIRST");
      releaseFirst();
      releaseFirst();
      expect(memory.files.get(first.uri)).toBe("FIRST");

      // Releasing the final retainer deletes the deferred file without touching the replacement.
      releaseOverlap();
      expect(memory.files.has(first.uri)).toBe(false);
      expect(memory.files.get(second.uri)).toBe("SECOND");

      // An unretained replacement deletes the previous file immediately.
      await refreshWorkspaceFileQueries(
        connection.queryClient,
        TEST_RUNNER_ID,
        "/repo",
        "incremental",
      );
      const third = await connection.queryClient.fetchQuery(options);
      expect(memory.files.has(second.uri)).toBe(false);
      expect(memory.files.has(third.uri)).toBe(true);
    } finally {
      stop();
      files.dispose();
      connection.queryClient.clear();
    }
  });
});

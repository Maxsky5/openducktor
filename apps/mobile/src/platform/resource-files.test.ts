import { describe, expect, test } from "bun:test";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { localImageResourceQueryOptions } from "@/rich-content/images/local-image-query";
import type { LocalFileSystem } from "./local-file-system";
import { createResourceFiles, watchResourceFileRemoval } from "./resource-files";

const createMemoryFileSystem = (responses: ReadonlyMap<string, [number, string]> = new Map()) => {
  const files = new Map<string, string>();
  const fileSystem: LocalFileSystem = {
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
    readBytes: async (uri) => new TextEncoder().encode(files.get(uri) ?? ""),
    readText: async (uri) => files.get(uri) ?? "",
    readBase64: async (uri) => files.get(uri) ?? "",
    writeBytes: async (uri, bytes) => {
      files.set(uri, new TextDecoder().decode(bytes));
    },
    writeBase64: async (uri, base64, append) => {
      files.set(uri, append ? `${files.get(uri) ?? ""}${base64}` : base64);
    },
    download: async (url, uri) => {
      const [status, body] = responses.get(url) ?? [404, ""];
      if (status >= 200 && status < 300) files.set(uri, body);
      return status;
    },
  };
  return { fileSystem, files };
};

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

describe("resource-files download", () => {
  test("keeps the file name in a folder of its own until the connection ends", async () => {
    const memory = createMemoryFileSystem(new Map([["https://host/a", [200, "PDF"]]]));
    const files = createResourceFiles(7, memory.fileSystem);

    const first = await files.download("https://host/a", "report.pdf");
    const second = await files.download("https://host/a", "report.pdf");
    expect(first).toEqual({
      uri: "file:///cache/openducktor-resources/7/1/report.pdf",
      status: 200,
    });
    expect(second.uri).toBe("file:///cache/openducktor-resources/7/2/report.pdf");
    expect(memory.files.get(first.uri)).toBe("PDF");

    files.dispose();
    expect(memory.files.size).toBe(0);
  });

  test("gives the status of a failed answer and writes no file", async () => {
    const memory = createMemoryFileSystem();
    const files = createResourceFiles(7, memory.fileSystem);

    expect(await files.download("https://host/gone", "report.pdf")).toEqual({
      uri: "file:///cache/openducktor-resources/7/1/report.pdf",
      status: 404,
    });
    expect(memory.files.size).toBe(0);
  });
});

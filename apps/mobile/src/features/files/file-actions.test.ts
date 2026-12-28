import { describe, expect, test } from "bun:test";
import type { WorkspaceFileDownloadInput } from "@openducktor/contracts";
import {
  fileActionTarget,
  FILE_DOWNLOAD_UPDATE_REASON,
  type FileActionTarget,
} from "@openducktor/frontend-core/files/file-actions";
import {
  chatLinkedFilePaths,
  resolveChatFilePath,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  downloadToPartFile,
  fileMenuItems,
  type ShareHostFileDependencies,
  shareHostFile,
} from "./file-actions";

const STREAM_ID = "6f1c1f0e-5b7a-4f43-9d39-3f0f4d8e2a10";

const taskFile: FileActionTarget = {
  runnerId: TEST_RUNNER_ID,
  file: { rootPath: "/repo/worktree", relativePath: "docs/report.pdf" },
};

type Shown = { kind: string; message: string; id?: string; description?: string };

const setup = ({
  downloadError,
  streamId = STREAM_ID,
  shareAvailable = true,
}: { downloadError?: string; streamId?: string | null; shareAvailable?: boolean } = {}) => {
  const shown: Shown[] = [];
  const dismissed: string[] = [];
  const prepared: WorkspaceFileDownloadInput[] = [];
  const downloads: { url: string; fileName: string }[] = [];
  const shared: { uri: string; title: string }[] = [];
  const feedback: ClientFeedback = {
    show: (kind, message, options) =>
      shown.push({
        kind,
        message,
        ...(options?.id !== undefined && { id: options.id }),
        ...(options?.description !== undefined && { description: options.description }),
      }),
    dismiss: (id) => dismissed.push(id),
  };
  const dependencies: ShareHostFileDependencies = {
    host: {
      filesystemPrepareFileDownload: async (input) => {
        prepared.push(input);
        return {
          rootPath: input.rootPath,
          relativePath: input.relativePath,
          revision: "rev-1",
          size: 2048,
          ...(streamId !== null && { streamId }),
        };
      },
    },
    endpoint: "https://host.example:4310/",
    download: async (url, fileName) => {
      downloads.push({ url, fileName });
      if (downloadError) throw new Error(downloadError);
      return `file:///cache/1/${fileName}`;
    },
    share: async (uri, title) => {
      shared.push({ uri, title });
      return shareAvailable;
    },
    feedback,
  };
  return { dependencies, shown, dismissed, prepared, downloads, shared };
};

describe("file menu items", () => {
  const paths = chatLinkedFilePaths(taskFile.file);

  test("offers Share file and the three copy actions", () => {
    const items = fileMenuItems(paths, true);
    expect(items.map((item) => [item.title, item.disabled ?? false])).toEqual([
      ["Share file", false],
      ["Copy file name", false],
      ["Copy relative path", false],
      ["Copy full path", false],
    ]);
  });

  test("turns Share file off with its reason on a host without file downloads", () => {
    const [share] = fileMenuItems(paths, false);
    expect(share).toMatchObject({ disabled: true, detail: FILE_DOWNLOAD_UPDATE_REASON });
  });
});

describe("download to a part file", () => {
  const response = (status: number, chunks: string[]) => {
    const stream = { closed: false };
    return {
      stream,
      status,
      headers: {},
      body: (async function* () {
        try {
          for (const chunk of chunks) yield new TextEncoder().encode(chunk);
        } finally {
          stream.closed = true;
        }
      })(),
    };
  };
  const partFiles = ({ failOnChunk }: { failOnChunk?: number } = {}) => {
    type Written = { fileName: string; chunks: string[] };
    const written: Written[] = [];
    const removed: string[] = [];
    const createPartFile = (fileName: string) => {
      const file: Written = { fileName, chunks: [] };
      written.push(file);
      return {
        uri: `file:///cache/1/${fileName}`,
        appendBase64: async () => {
          throw new Error("A download writes raw bytes.");
        },
        appendBytes: async (bytes: Uint8Array) => {
          if (file.chunks.length === failOnChunk) throw new Error("The disk is full.");
          file.chunks.push(new TextDecoder().decode(bytes));
        },
      };
    };
    return { written, removed, createPartFile, remove: (uri: string) => void removed.push(uri) };
  };

  test("writes each chunk of a 2xx answer, and sends no header", async () => {
    const answer = response(200, ["he", "llo"]);
    const requests: Readonly<Record<string, string>>[] = [];
    const files = partFiles();
    const download = downloadToPartFile(async (_method, _url, headers) => {
      requests.push(headers);
      return answer;
    }, files);

    expect(await download("https://host/media-preview/x", "notes.txt")).toBe(
      "file:///cache/1/notes.txt",
    );
    expect(requests).toEqual([{}]);
    expect(files.written).toEqual([{ fileName: "notes.txt", chunks: ["he", "llo"] }]);
  });

  test.each([
    [302, "The host answered the download with HTTP 302. Try again."],
    [404, "The download link expired. Try again."],
    [410, "The file changed or no longer exists. Try again."],
  ])("writes no file and fails with the reason of HTTP %d", async (status, reason) => {
    const answer = response(status, ["moved"]);
    const files = partFiles();
    const download = downloadToPartFile(async () => answer, files);

    await expect(download("https://host/media-preview/x", "notes.txt")).rejects.toThrow(reason);
    expect(files.written).toEqual([]);
  });

  test("closes the answer and removes the partial file when a write fails", async () => {
    const answer = response(200, ["he", "llo", "!"]);
    const files = partFiles({ failOnChunk: 1 });
    const download = downloadToPartFile(async () => answer, files);

    await expect(download("https://host/media-preview/x", "notes.txt")).rejects.toThrow(
      "The disk is full.",
    );
    expect(answer.stream.closed).toBe(true);
    expect(files.removed).toEqual(["file:///cache/1/notes.txt"]);
  });
});

describe("share host file", () => {
  test("shares an external chat link from the same directory as its preview", async () => {
    const link = resolveChatFilePath("../out/story.jpg", "/repo/worktree", "workspace");
    if (link.kind !== "file") throw new Error("Expected a file link.");
    const target = fileActionTarget(TEST_RUNNER_ID, link.file, {
      workspaceId: "ws-1",
      sessionId: "chat-1",
    });
    expect(fileMenuItems(chatLinkedFilePaths(target.file), true).map((item) => item.id)).toEqual([
      "share",
      "copy-name",
      "copy-full",
    ]);
    const run = setup();
    await shareHostFile(target, run.dependencies);
    expect(run.prepared).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo/out",
        relativePath: "story.jpg",
        scope: { kind: "local" },
      },
    ]);
    expect(run.shared).toEqual([{ uri: "file:///cache/1/story.jpg", title: "story.jpg" }]);
  });

  test("downloads the stream of the prepared file under its name and opens the share sheet", async () => {
    const run = setup();
    await shareHostFile(taskFile, run.dependencies);

    expect(run.prepared).toEqual([
      { runnerId: TEST_RUNNER_ID, rootPath: "/repo/worktree", relativePath: "docs/report.pdf" },
    ]);
    expect(run.downloads).toEqual([
      { url: `https://host.example:4310/media-preview/${STREAM_ID}`, fileName: "report.pdf" },
    ]);
    expect(run.shared).toEqual([{ uri: "file:///cache/1/report.pdf", title: "report.pdf" }]);
    // The download notice stays until the download ends, and nothing shows after the sheet.
    expect(run.shown.map(({ kind, message }) => [kind, message])).toEqual([
      ["info", "Downloading report.pdf"],
      ["info", "Downloading report.pdf"],
    ]);
    expect(run.shown[1]?.description).toBe("2 KB");
    expect(run.dismissed).toEqual([run.shown[0]?.id ?? ""]);
  });

  test("sends the chat scope of a chat folder file", async () => {
    const run = setup();
    const session = { workspaceId: "ws-1", sessionId: "chat-1" };
    await shareHostFile(fileActionTarget(TEST_RUNNER_ID, taskFile.file, session), run.dependencies);
    expect(run.prepared[0]?.scope).toEqual({ kind: "chat", session });
  });

  test("replaces the download notice with the reason of a failed download", async () => {
    const reason = "The download link expired. Try again.";
    const run = setup({ downloadError: reason });
    await shareHostFile(taskFile, run.dependencies);

    expect(run.shared).toEqual([]);
    const failure = run.shown.at(-1);
    expect(failure).toEqual({
      kind: "error",
      message: "report.pdf was not shared.",
      id: run.shown[0]?.id ?? "",
      description: reason,
    });
  });

  test("shows the reason when the host gives no download link", async () => {
    const run = setup({ streamId: null });
    await shareHostFile(taskFile, run.dependencies);

    expect(run.downloads).toEqual([]);
    expect(run.shown.at(-1)?.description).toBe("The host did not give a download link. Try again.");
  });

  test("tells when the device cannot share files", async () => {
    const run = setup({ shareAvailable: false });
    await shareHostFile(taskFile, run.dependencies);

    expect(run.shown.at(-1)).toEqual({
      kind: "warning",
      message: "Sharing is not available on this device.",
    });
  });
});

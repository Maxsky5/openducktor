import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { toast } from "sonner";
import { downloadFile } from "./file-download";

const STREAM_ID = "6f1c2c43-3a43-4c39-9f5b-3c1f8e2a1b77";
const target = {
  runnerId: TEST_RUNNER_ID,
  file: { rootPath: "/repo", relativePath: "docs/report.pdf" },
  scope: { kind: "local" as const },
};
const dependencies = {
  host: {
    filesystemPrepareFileDownload: mock(async () => ({
      rootPath: "/repo",
      relativePath: "docs/report.pdf",
      revision: "r1",
      size: 5,
      streamId: STREAM_ID,
    })),
  },
  resolveMediaSource: async (streamId: string) => ({
    src: `http://127.0.0.1:1/media-preview/${streamId}`,
    crossOrigin: "anonymous" as const,
  }),
};

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

const stubFetch = (response: Response) => {
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(response);
  restores.push(() => fetchSpy.mockRestore());
  return fetchSpy;
};

describe("downloadFile", () => {
  test("saves the file with its original name through an anchor download", async () => {
    const fetchSpy = stubFetch(new Response("hello", { headers: { "content-length": "5" } }));
    const clicked: string[] = [];
    const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.download);
    });
    restores.push(() => click.mockRestore());

    await downloadFile(target, dependencies);

    expect(dependencies.host.filesystemPrepareFileDownload).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      rootPath: "/repo",
      relativePath: "docs/report.pdf",
      scope: { kind: "local" },
    });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:1/media-preview/${STREAM_ID}`);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
    expect(clicked).toEqual(["report.pdf"]);
  });

  test("keeps every byte of a file larger than one Blob part, in order", async () => {
    const size = 9 * 1024 * 1024;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < size; offset += 1024 * 1024) {
          controller.enqueue(new Uint8Array(1024 * 1024).fill(offset / (1024 * 1024)));
        }
        controller.close();
      },
    });
    stubFetch(new Response(body));
    const saved: Blob[] = [];
    const createUrl = spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      if (blob instanceof Blob) saved.push(blob);
      return "blob:download";
    });
    const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    restores.push(
      () => createUrl.mockRestore(),
      () => click.mockRestore(),
    );

    await downloadFile(target, dependencies);

    const bytes = new Uint8Array(await (saved[0] ?? new Blob()).arrayBuffer());
    expect(bytes.byteLength).toBe(size);
    expect([bytes[0], bytes[4 * 1024 * 1024], bytes[size - 1]]).toEqual([0, 4, 8]);
  });

  test("tells the user to try again when the link expired, and offers Retry", async () => {
    stubFetch(new Response(null, { status: 404 }));
    const error = spyOn(toast, "error").mockImplementation(() => "toast-id");
    restores.push(() => error.mockRestore());

    await downloadFile(target, dependencies);

    const [title, options] = error.mock.calls[0] ?? [];
    expect(title).toBe("Failed to download report.pdf");
    expect(options).toMatchObject({
      description: "The download link expired. Try again.",
      action: { label: "Retry" },
    });
  });
});

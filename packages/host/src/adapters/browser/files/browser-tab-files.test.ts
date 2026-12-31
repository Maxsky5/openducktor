import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "../../attachments/local-attachment-adapter";
import { createLocalAttachmentService } from "../../../application/attachments/local-attachment-service";
import { createBrowserPromptBook } from "../../../application/browser/browser-prompt-book";
import { createBrowserTabFiles } from "./browser-tab-files";

test("the prompt owns staged files until it discards them, including after upload preparation", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-stage-"));
  const stageDirectory = () => root;
  const { stageBytes } = createLocalAttachmentService({
    ...createLocalAttachmentAdapter(),
    stageDirectory,
  });
  const files = createBrowserTabFiles(stageDirectory, false, stageBytes);
  const run = Effect.runPromise;
  try {
    const { path } = await run(
      files.stage({ name: "example.txt", bytes: new TextEncoder().encode("sent") }),
    );
    const staged = new Set([path]);
    const [upload] = await run(files.upload("tab", [path], staged));
    expect(await readFile(path, "utf8")).toBe("sent");
    await run(files.discard(staged));
    expect(await readFile(upload!, "utf8")).toBe("sent");
  } finally {
    await run(files.close("tab"));
    await rm(root, { force: true, recursive: true });
  }
});

test("the chooser removes unused uploads and keeps native files and unrelated attachments", async () => {
  const run = Effect.runPromise;
  const root = await mkdtemp(join(tmpdir(), "browser-chooser-"));
  const stageDirectory = () => join(root, "staged");
  const { stageBytes } = createLocalAttachmentService({
    ...createLocalAttachmentAdapter(),
    stageDirectory,
  });
  const files = createBrowserTabFiles(stageDirectory, true, stageBytes);
  const jobs: Promise<void>[] = [];
  const book = createBrowserPromptBook(
    { update() {} },
    () => crypto.randomUUID(),
    files,
    (job) => jobs.push(run(job)),
  );
  const tabId = "tab";
  const accepted: string[] = [];
  const choose = () => {
    const { promptId } = book.add(
      tabId,
      { kind: "file_chooser", multiple: true, accept: [], startedByAgent: false },
      (answer) =>
        Effect.sync(() => {
          if (answer.kind === "file_chooser") accepted.push(...answer.paths);
        }),
    );
    return { tabId, promptId };
  };
  const file = { name: "upload.txt", bytes: new TextEncoder().encode("upload") };
  try {
    const native = join(root, "native.txt");
    await writeFile(native, "native");
    const unrelated = await run(stageBytes(file));
    const first = choose();
    const winner = await run(book.stageUpload(first, file));
    const loser = await run(book.stageUpload(first, file));
    const answer = (promptId: string, paths: string[]) =>
      run(book.answer(tabId, promptId, { kind: "file_chooser", paths }));
    await answer(first.promptId, [winner.path, native]);
    await expect(answer(first.promptId, [loser.path])).rejects.toThrow("no longer open");
    await expect(run(book.stageUpload(first, file))).rejects.toThrow("no longer open");
    expect(await readFile(accepted[0]!, "utf8")).toBe("upload");
    expect(accepted[1]).toBe(native);
    const second = choose();
    await run(book.stageUpload(second, file));
    await expect(answer(second.promptId, [unrelated.path])).rejects.toThrow(
      "staged for this prompt",
    );
    await run(book.stageUpload(choose(), file));
    book.clearTab(tabId);
    await Promise.all(jobs);
    await run(files.close(tabId));
    expect(await Bun.file(accepted[0]!).exists()).toBe(false);
    expect(await readFile(native, "utf8")).toBe("native");
    expect(await readFile(unrelated.path, "utf8")).toBe("upload");
    expect(await readdir(stageDirectory())).toHaveLength(1);
  } finally {
    await run(files.close(tabId));
    await rm(root, { force: true, recursive: true });
  }
});

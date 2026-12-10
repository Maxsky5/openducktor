import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import { Effect } from "effect";
import { createLocalAttachmentAdapter } from "./local-attachment-adapter";
import { createQueueAttachments } from "./queue-attachment-adapter";

const attachment = (id: string, file: string): AgentSessionUserMessagePart => ({
  kind: "attachment",
  attachment: { id, name: path.basename(file), kind: "pdf", path: file },
});

const paths = (parts: readonly AgentSessionUserMessagePart[]) =>
  parts.flatMap((part) => (part.kind === "attachment" ? [part.attachment.path] : []));

test("keeps each entry's attachments in its own folder and deletes them when it leaves", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "queue-attachments-"));
  try {
    const stage = path.join(root, "stage");
    const queueDirectory = path.join(root, "queue");
    await mkdir(stage);
    await mkdir(queueDirectory);
    const staged = path.join(stage, "1-plan.pdf");
    await writeFile(staged, "plan");
    const files = createQueueAttachments(
      { ...createLocalAttachmentAdapter(), stageDirectory: () => stage },
      queueDirectory,
    );
    const first = { workspaceId: "workspace", submissionId: "first" };
    const second = { workspaceId: "workspace", submissionId: "second" };
    const run = Effect.runPromise;

    const kept = await run(files.keep(first, [attachment("plan", staged)]));
    const copy = await run(files.keep(second, [attachment("plan", staged)]));
    expect(paths(kept)).toEqual([path.join(queueDirectory, "workspace", "first", "1-plan.pdf")]);
    expect(paths(copy)).toEqual([path.join(queueDirectory, "workspace", "second", "1-plan.pdf")]);

    await rm(staged);
    const delivered = await run(files.materialize(kept));
    expect(paths(delivered)).toEqual([staged]);
    expect(await readFile(staged, "utf8")).toBe("plan");

    await run(files.prune(first, []));
    expect(await readdir(path.join(queueDirectory, "workspace"))).toEqual(["second"]);

    await writeFile(path.join(queueDirectory, "workspace", "second", ".tmp-left"), "");
    await mkdir(path.join(queueDirectory, "workspace", "orphan"));
    await run(files.sweep([{ entry: second, parts: copy }]));
    expect(await readdir(path.join(queueDirectory, "workspace"))).toEqual(["second"]);
    expect(await readdir(path.join(queueDirectory, "workspace", "second"))).toEqual(["1-plan.pdf"]);

    await run(files.prune(second, []));
    expect(await readdir(queueDirectory)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

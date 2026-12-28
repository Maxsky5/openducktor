import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import { createClaudeSessionMetadataAdapter } from "./claude-session-metadata-adapter";

const runMetadata = async (config: string, ...args: string[]): Promise<string> => {
  const child = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "test-support", "claude-session-metadata.ts"),
      ...args,
    ],
    {
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 4_000,
      killSignal: "SIGKILL",
    },
  );
  try {
    const [code, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, error }).toEqual({ code: 0, error: "" });
    return output.trim();
  } finally {
    child.kill();
    await child.exited;
  }
};

test("reads a native fork's original directory after both worktrees are removed and the host restarts", async () => {
  const config = await mkdtemp(join(tmpdir(), "claude-session-metadata-"));
  try {
    const saved = z
      .object({ externalSessionId: z.string(), workingDirectory: z.string() })
      .parse(JSON.parse(await runMetadata(config, "prepare-fork")));
    const workingDirectory = JSON.parse(await runMetadata(config, "read", saved.externalSessionId));
    expect(workingDirectory).toBe(saved.workingDirectory);
  } finally {
    await rm(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

let config = "";
beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), "claude-session-metadata-"));
});
afterEach(async () => {
  await rm(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const writeTranscript = async (folder: string, id: string, rows: readonly object[]) => {
  const project = join(config, "projects", folder);
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, `${id}.jsonl`),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
};

const readDirectory = (id: string) =>
  Effect.runPromise(
    createClaudeSessionMetadataAdapter(() => ({
      CLAUDE_CONFIG_DIR: config,
    })).readWorkingDirectories([id]),
  ).then((reads) => reads.get(id));

const expectFailure = async (id: string, reason: RegExp) => {
  const read = await readDirectory(id);
  if (read?.kind !== "failed")
    throw new Error(`Expected a failed read, got ${JSON.stringify(read)}.`);
  expect(read.error.operation).toBe("claude.session.metadata.readWorkingDirectory");
  expect(read.error.message).toContain(id);
  expect(read.error.message).toMatch(reason);
  expect(read.error.message).toMatch(/then retry\.$/);
};

test("reads no directory for a session that has no transcript", async () => {
  expect(await readDirectory(randomUUID())).toEqual({ kind: "read", directory: null });
});

test("reads the first cwd when a large image in the first prompt comes before it", async () => {
  const id = randomUUID();
  const image = { type: "image", source: { type: "base64", data: "A".repeat(600 * 1024) } };
  await writeTranscript("image", id, [
    { type: "custom-title", customTitle: "Image session", sessionId: id },
    { type: "user", message: { role: "user", content: [image] }, cwd: config, sessionId: id },
    { type: "assistant", cwd: join(config, "later"), sessionId: id },
  ]);
  expect(await readDirectory(id)).toEqual({ kind: "read", directory: config });
});

test("reads the relocated directory at the end of the transcript", async () => {
  const id = randomUUID();
  await writeTranscript("relocated", id, [
    { type: "user", cwd: config, sessionId: id },
    { type: "relocated", relocatedCwd: join(config, "moved"), sessionId: id },
  ]);
  expect(await readDirectory(id)).toEqual({ kind: "read", directory: join(config, "moved") });
});

test("reads no directory while Claude has not written the first message", async () => {
  const id = randomUUID();
  await writeTranscript("starting", id, []);
  expect(await readDirectory(id)).toEqual({ kind: "read", directory: null });

  const startRows = [
    { type: "session-owner", via: "login", sessionId: id },
    { type: "queue-operation", operation: "enqueue", sessionId: id },
    { type: "queue-operation", operation: "dequeue", sessionId: id },
  ];
  await writeTranscript("starting", id, startRows);
  expect(await readDirectory(id)).toEqual({ kind: "read", directory: null });

  await writeTranscript("starting", id, [
    ...startRows,
    { type: "user", cwd: config, sessionId: id },
  ]);
  expect(await readDirectory(id)).toEqual({ kind: "read", directory: config });
});

test("fails a transcript that has messages but no absolute working directory", async () => {
  for (const cwd of [undefined, "", "relative/worktree"]) {
    const id = randomUUID();
    await writeTranscript("missing", id, [{ type: "user", cwd, sessionId: id }]);
    await expectFailure(id, /no absolute working directory/);
  }
});

test("fails a transcript that cannot be parsed", async () => {
  const id = randomUUID();
  await mkdir(join(config, "projects", "corrupt"), { recursive: true });
  await writeFile(join(config, "projects", "corrupt", `${id}.jsonl`), "{not json\n");
  await expectFailure(id, /Cannot read the transcript/);
});

test("fails a session ID that has transcripts in two project folders", async () => {
  const id = randomUUID();
  for (const folder of ["first", "second"]) await writeTranscript(folder, id, [{ cwd: config }]);
  await expectFailure(id, /Multiple Claude transcripts/);
});

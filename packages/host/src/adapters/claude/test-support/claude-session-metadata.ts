import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as sdk from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import {
  addGitWorktree,
  initGitRepository,
  runFixtureGit,
} from "../../../test-support/git-repository-fixture";
import { createClaudeSessionMetadataAdapter } from "../claude-session-metadata-adapter";

const config = await realpath(process.env.CLAUDE_CONFIG_DIR!);
const read = (id: string) =>
  Effect.runPromise(
    createClaudeSessionMetadataAdapter(() => process.env)
      .readWorkingDirectories([id])
      .pipe(
        Effect.flatMap((directories) => {
          const read = directories.get(id);
          if (read?.kind === "failed") return Effect.fail(read.error);
          return Effect.succeed(read?.directory ?? null);
        }),
      ),
  );
if (process.argv[2] === "prepare-fork") {
  const repo = join(config, "repo");
  const origin = join(config, "origin");
  const destination = join(config, "destination");
  await mkdir(repo);
  initGitRepository(repo);
  addGitWorktree(repo, origin, "origin");
  addGitWorktree(repo, destination, "destination");
  const project = join(config, "projects", origin.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(project, { recursive: true });
  const sourceId = randomUUID();
  const userId = randomUUID();
  const replyId = randomUUID();
  const base = {
    cwd: origin,
    sessionId: sourceId,
    timestamp: "2026-10-22T10:00:00.000Z",
    isSidechain: false,
  };
  await writeFile(
    join(project, `${sourceId}.jsonl`),
    [
      {
        ...base,
        type: "user",
        uuid: userId,
        parentUuid: null,
        message: { role: "user", content: "Inspect the source worktree" },
      },
      {
        ...base,
        type: "assistant",
        uuid: replyId,
        parentUuid: userId,
        message: {
          id: "reply",
          role: "assistant",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Source inspected" }],
        },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n",
  );
  const fork = await sdk.forkSession(sourceId, { dir: origin, upToMessageId: replyId });
  assert.notEqual(fork.sessionId, sourceId);
  assert.equal(await read(fork.sessionId), origin);
  runFixtureGit(repo, "worktree", "remove", "--force", destination);
  runFixtureGit(repo, "worktree", "remove", "--force", origin);
  process.stdout.write(
    JSON.stringify({ externalSessionId: fork.sessionId, workingDirectory: origin }),
  );
} else if (process.argv[2] === "read") {
  process.stdout.write(JSON.stringify(await read(process.argv[3]!)));
} else {
  throw new Error("Unknown metadata fixture action.");
}

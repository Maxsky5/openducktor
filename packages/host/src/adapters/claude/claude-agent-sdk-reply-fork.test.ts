import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { expect, test } from "bun:test";
import { readClaudeCurrentFork } from "./claude-agent-sdk-reply-fork";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Git setup and SDK transcript reads take several seconds on Windows.
test("forks the exact Claude reply and reloads its history in the fork worktree after restart", async () => {
  const config = await mkdtemp(join(tmpdir(), "claude-reply-fork-"));
  try {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "test-support", "claude-reply-fork.ts")],
      {
        env: { ...process.env, CLAUDE_CONFIG_DIR: config },
        stdout: "inherit",
        stderr: "inherit",
        timeout: 8_000,
        killSignal: "SIGKILL",
      },
    );
    expect(await child.exited).toBe(0);
  } finally {
    await rm(config, { recursive: true, force: true });
  }
}, 10_000);

test("the current Claude chain must include the submitted prompt and settle every tool use", async () => {
  const source = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    workingDirectory: "/repo",
    runtimeKind: "claude" as const,
    externalSessionId: "parent",
  };
  const common = {
    session_id: source.externalSessionId,
    parent_tool_use_id: null,
    parent_agent_id: null,
  };
  const prompt = {
    ...common,
    uuid: "input",
    type: "user" as const,
    message: { content: "Question" },
  };
  const tool = {
    ...common,
    uuid: "tool",
    type: "assistant" as const,
    message: { content: [{ type: "tool_use", id: "call" }] },
  };
  const answer = {
    ...common,
    uuid: "answer",
    type: "user" as const,
    message: { content: [{ type: "tool_result", tool_use_id: "call" }] },
  };
  expect(
    await readClaudeCurrentFork(source, "missing", { getSessionMessages: async () => [prompt] }),
  ).toBeNull();
  expect(
    await readClaudeCurrentFork(source, "input", {
      getSessionMessages: async () => [prompt, tool],
    }),
  ).toBeNull();
  expect(
    await readClaudeCurrentFork(source, "input", {
      getSessionMessages: async () => [prompt, tool, answer],
    }),
  ).toBe("answer");
});

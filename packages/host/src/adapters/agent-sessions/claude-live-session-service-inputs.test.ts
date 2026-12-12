import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  requireClaudePolicy,
  toClaudeSendInput,
  toClaudeStartInput,
} from "./claude-live-session-service-inputs";

const claudeRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "claude",
} as const;

describe("Claude live-session service inputs", () => {
  test("rejects control inputs routed to a different runtime", async () => {
    await expect(Effect.runPromise(requireClaudePolicy("codex", "start-session"))).rejects.toThrow(
      "requires a Claude runtime",
    );
  });

  test("maps public inputs without leaking present undefined optional fields", () => {
    const startInput = toClaudeStartInput({
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      systemPrompt: "Build",
      model: undefined,
    });
    const sendInput = toClaudeSendInput({
      delivery: "new_turn",
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      parts: [
        {
          kind: "attachment",
          attachment: {
            id: "attachment-1",
            path: "/repo/worktree/image.png",
            name: "image.png",
            kind: "image",
            mime: undefined,
          },
        },
      ],
      systemPrompt: undefined,
    });

    expect(startInput).toEqual({
      ...claudeRepoScope,
      runtimePolicy: { kind: "claude" },
      workingDirectory: "/repo/worktree",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      systemPrompt: "Build",
    });
    expect(sendInput).toEqual({
      ...claudeRepoScope,
      runtimePolicy: { kind: "claude" },
      delivery: "new_turn",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      parts: [
        {
          kind: "attachment",
          attachment: {
            id: "attachment-1",
            path: "/repo/worktree/image.png",
            name: "image.png",
            kind: "image",
          },
        },
      ],
    });
  });
});

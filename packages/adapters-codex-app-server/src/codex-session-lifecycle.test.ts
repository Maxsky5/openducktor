import { describe, expect, test } from "bun:test";
import type { PolicyBoundSessionRef, ResumeAgentSessionInput } from "@openducktor/core";
import {
  codexThreadStartResultFixture,
  defaultCodexEffectivePolicy,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import {
  sessionStateFromExistingThread,
  sessionStateFromThreadResume,
} from "./codex-session-lifecycle";
import type { CodexThreadResumeResult } from "./types";

const threadResumeResponse: CodexThreadResumeResult = {
  ...codexThreadStartResultFixture("thread-1", "thread/resume"),
  thread: {
    ...codexThreadStartResultFixture("thread-1", "thread/resume").thread,
    id: "thread-1",
    cwd: "/repo",
    createdAt: 1_778_112_000,
    preview: "Existing Codex session",
    status: { type: "active", activeFlags: [] },
  },
};

describe("codex session lifecycle", () => {
  test("keeps existing-thread state free of local live status", () => {
    const sharedInput = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "planner" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Follow the plan.",
      externalSessionId: "thread-1",
    } satisfies ResumeAgentSessionInput;
    const model = { providerId: "openai", modelId: "gpt-5", variant: "medium" } as const;

    const resumed = sessionStateFromThreadResume(
      sharedInput,
      "runtime-1",
      model,
      threadResumeResponse,
    );
    const existingThreadSession = sessionStateFromExistingThread(
      sharedInput satisfies PolicyBoundSessionRef,
      "runtime-1",
      model,
      threadResumeResponse,
    );

    expect(resumed).toMatchObject({
      runtimeId: "runtime-1",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      threadId: "thread-1",
      workingDirectory: "/repo",
      model,
      summary: {
        externalSessionId: "thread-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "repo",
          taskId: "task-1",
          role: "planner",
        },
        status: "running",
      },
      liveStatus: {
        classification: "running",
      },
    });
    expect(existingThreadSession).toMatchObject({
      runtimeId: "runtime-1",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      threadId: "thread-1",
      workingDirectory: "/repo",
      model,
      summary: {
        externalSessionId: "thread-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "repo",
          taskId: "task-1",
          role: "planner",
        },
        status: "running",
      },
    });
    expect(existingThreadSession.liveStatus).toBeUndefined();
  });

  test("restores the runtime model for existing-thread state without a saved selection", () => {
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "qa" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Review the work.",
      externalSessionId: "thread-1",
    } satisfies PolicyBoundSessionRef;

    const existingThreadSession = sessionStateFromExistingThread(
      input,
      "runtime-1",
      undefined,
      threadResumeResponse,
    );

    expect(existingThreadSession.model).toEqual({
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-5",
      variant: "medium",
    });
    expect(existingThreadSession.summary.startedAt).toBe("2026-05-07T00:00:00.000Z");
    expect(existingThreadSession.liveStatus).toBeUndefined();
  });

  test.each([
    { serviceTier: "priority", speed: "priority" },
    { serviceTier: "default", speed: undefined },
    { serviceTier: null, speed: undefined },
  ])("restores native service tier $serviceTier as speed $speed", ({ serviceTier, speed }) => {
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "repository", workspaceId: "repo" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      externalSessionId: "thread-1",
    } satisfies PolicyBoundSessionRef;

    const session = sessionStateFromExistingThread(input, "runtime-1", undefined, {
      ...threadResumeResponse,
      serviceTier,
    });

    expect(session.model?.speed).toBe(speed);
  });
});

import { TEST_RUNNER_ID } from "../test-support/runner-id";
import { expect } from "bun:test";
import type { AgentSessionRecord, DirectMergeRecord, PullRequest } from "@openducktor/contracts";
import { Effect } from "effect";

export const expectFailureTag = async <A, E>(
  effect: Effect.Effect<A, E>,
  expectedTag: string,
): Promise<E> => {
  const failure = await Effect.runPromise(Effect.flip(effect));
  expect(failure).toHaveProperty("_tag", expectedTag);
  return failure;
};

export const createAgentSessionRecord = (
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => {
  const runtimeKind = overrides.runtimeKind ?? "opencode";
  return {
    externalSessionId: "session-1",
    role: "build",
    startedAt: "2026-06-10T10:00:00.000Z",
    runtimeKind,
    runtimeProfileId: runtimeKind,
    runnerId: TEST_RUNNER_ID,
    workingDirectory: "/repos/fairnest/worktrees/session-1",
    selectedModel: null,
    ...overrides,
  };
};

export const createPullRequestRecord = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  providerId: "github",
  number: 42,
  url: "https://github.com/acme/fairnest/pull/42",
  state: "open",
  createdAt: "2026-06-10T10:00:00.000Z",
  updatedAt: "2026-06-10T10:00:00.000Z",
  ...overrides,
});

export const createDirectMergeRecord = (
  overrides: Partial<DirectMergeRecord> = {},
): DirectMergeRecord => ({
  method: "squash",
  sourceBranch: "task/fairnest-1",
  targetBranch: { remote: "origin", branch: "main" },
  mergedAt: "2026-06-10T11:00:00.000Z",
  ...overrides,
});

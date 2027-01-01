import { describe, expect, test } from "bun:test";
import type { TaskApprovalContext } from "@openducktor/contracts";
import { createGitProviderContextFixture } from "../../test-support/shared-test-fixtures";
import type { TaskApprovalFlowState } from "./task-approval-flow-state";
import {
  resolveCurrentTaskApprovalMode,
  resolveTaskApprovalOpenMode,
  resolveTaskApprovalSubmissionRoute,
} from "./task-approval-transition-resolver";

const approvalContext = (overrides: Partial<TaskApprovalContext> = {}): TaskApprovalContext => ({
  taskId: "TASK-1",
  taskStatus: "human_review",
  workingDirectory: "/repo/.worktrees/TASK-1",
  sourceBranch: "odt/TASK-1",
  targetBranch: { remote: "origin", branch: "main" },
  publishTarget: { remote: "origin", branch: "main" },
  defaultMergeMethod: "merge_commit",
  hasUncommittedChanges: false,
  uncommittedFileCount: 0,
  pullRequest: undefined,
  directMerge: undefined,
  suggestedSquashCommitMessage: undefined,
  ...overrides,
});

const openState = (overrides: Partial<Extract<TaskApprovalFlowState, { kind: "open" }>> = {}) =>
  ({
    kind: "open",
    phase: "ready",
    stage: "approval",
    taskId: "TASK-1",
    mode: "direct_merge",
    mergeMethod: "merge_commit",
    pullRequestDraftMode: "manual",
    title: "Task",
    body: "",
    squashCommitMessage: "",
    squashCommitMessageTouched: false,
    errorMessage: null,
    errorOutcomeUnknown: false,
    isMergeUndone: false,
    approvalContext: approvalContext(),
    approvalContextError: null,
    workspaceIdentity: { workspaceId: "workspace-repo" },
    ...overrides,
  }) satisfies TaskApprovalFlowState;

describe("resolveTaskApprovalOpenMode", () => {
  test.each([
    {
      name: "keeps an explicit requested mode",
      requestedMode: "direct_merge" as const,
      gitProviderContext: createGitProviderContextFixture(),
      expected: "direct_merge" as const,
    },
    {
      name: "defaults to Pull Request mode when the provider supports it",
      requestedMode: undefined,
      gitProviderContext: createGitProviderContextFixture(),
      expected: "pull_request" as const,
    },
    {
      name: "keeps Pull Request mode when health is unavailable",
      requestedMode: undefined,
      gitProviderContext: createGitProviderContextFixture({ available: false }),
      expected: "pull_request" as const,
    },
    {
      name: "falls back to direct merge when no provider is configured",
      requestedMode: undefined,
      gitProviderContext: null,
      expected: "direct_merge" as const,
    },
    {
      name: "falls back to direct merge when Pull Requests are unsupported",
      requestedMode: undefined,
      gitProviderContext: createGitProviderContextFixture({ supportsPullRequests: false }),
      expected: "direct_merge" as const,
    },
  ])("$name", ({ gitProviderContext, expected, requestedMode }) => {
    expect(
      resolveTaskApprovalOpenMode({
        gitProviderContext,
        requestedMode,
      }),
    ).toBe(expected);
  });
});

describe("resolveCurrentTaskApprovalMode", () => {
  test.each([
    {
      name: "keeps Pull Request mode while the provider read is pending",
      gitProviderContext: undefined,
      expected: "pull_request" as const,
    },
    {
      name: "keeps Pull Request mode when the provider supports it",
      gitProviderContext: createGitProviderContextFixture({ available: false }),
      expected: "pull_request" as const,
    },
    {
      name: "uses Direct Merge when the current provider does not support Pull Requests",
      gitProviderContext: createGitProviderContextFixture({ supportsPullRequests: false }),
      expected: "direct_merge" as const,
    },
    {
      name: "uses Direct Merge when no provider is configured",
      gitProviderContext: null,
      expected: "direct_merge" as const,
    },
  ])("$name", ({ expected, gitProviderContext }) => {
    expect(resolveCurrentTaskApprovalMode("pull_request", gitProviderContext)).toBe(expected);
  });
});

describe("resolveTaskApprovalSubmissionRoute", () => {
  test.each([
    {
      name: "ignores closed state",
      state: { kind: "closed" } satisfies TaskApprovalFlowState,
    },
    {
      name: "ignores a loading approval state",
      state: openState({ phase: "loading" }),
    },
    {
      name: "ignores a submitting approval state",
      state: openState({ phase: "submitting" }),
    },
    {
      name: "ignores approval submission when approval context is missing",
      state: openState({ approvalContext: null }),
    },
    {
      name: "ignores direct merge completion state",
      state: openState({ stage: "complete_direct_merge" }),
    },
  ])("$name", ({ state }) => {
    expect(resolveTaskApprovalSubmissionRoute(state)).toEqual({ kind: "ignore" });
  });

  test("routes missing builder worktree completion", () => {
    const state = openState({
      stage: "missing_worktree",
      approvalContext: null,
    });
    expect(resolveTaskApprovalSubmissionRoute(state).kind).toBe("close_missing_worktree");
  });

  test("routes Close Task when the approval context read failed", () => {
    const failed = openState({
      mode: "close_task",
      approvalContext: null,
      approvalContextError: "The task worktree has a detached HEAD.",
    });

    expect(resolveTaskApprovalSubmissionRoute(failed).kind).toBe("close_task");
    expect(resolveTaskApprovalSubmissionRoute({ ...failed, mode: "direct_merge" }).kind).toBe(
      "ignore",
    );
  });

  test.each([
    { mode: "direct_merge", kind: "submit_direct_merge" },
    { mode: "pull_request", kind: "submit_pull_request" },
  ] as const)("routes a $mode submission", ({ kind, mode }) => {
    expect(resolveTaskApprovalSubmissionRoute(openState({ mode })).kind).toBe(kind);
  });
});

import { describe, expect, test } from "bun:test";
import type { WorkspaceSession } from "@openducktor/contracts";
import {
  sessionHasPullRequestMergeChoice,
  sessionPullRequestMergeActionChoiceKey,
  sessionPullRequestMergeActionChoices,
} from "./session-pull-request-merge-action";

const session = (overrides: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
  id: "chat-1",
  runtimeKind: "codex",
  runnerId: "runner-1",
  externalSessionId: "external-1",
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: "/worktrees/chat-1",
    branchName: "feature/chat-1",
    worktreeState: "present",
  },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ...overrides,
});

describe("session pull request merge choices", () => {
  test("names the global setting in the default choice once it loads", () => {
    expect(sessionPullRequestMergeActionChoices(undefined).map(({ label }) => label)).toEqual([
      "Default",
      "Keep session",
      "Archive session",
      "Archive session and remove worktree",
    ]);
    expect(sessionPullRequestMergeActionChoices("archive")[0]).toMatchObject({
      key: "default",
      value: null,
      label: "Default (Archive session)",
    });
  });

  test("keys a missing choice as the default", () => {
    expect(sessionPullRequestMergeActionChoiceKey(undefined)).toBe("default");
    expect(sessionPullRequestMergeActionChoiceKey(null)).toBe("default");
    expect(sessionPullRequestMergeActionChoiceKey("keep")).toBe("keep");
  });

  test("offers the choice only to an active worktree session with a branch", () => {
    expect(sessionHasPullRequestMergeChoice(session())).toBe(true);
    expect(sessionHasPullRequestMergeChoice(session({ archivedAt: 2 }))).toBe(false);
    expect(
      sessionHasPullRequestMergeChoice(
        session({ executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" } }),
      ),
    ).toBe(false);
    expect(
      sessionHasPullRequestMergeChoice(
        session({
          executionTarget: {
            kind: "local_worktree",
            workingDirectory: "/worktrees/detached",
            branchName: null,
            worktreeState: "present",
          },
        }),
      ),
    ).toBe(false);
  });
});

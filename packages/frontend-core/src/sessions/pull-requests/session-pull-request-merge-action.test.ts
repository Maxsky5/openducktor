import { describe, expect, test } from "bun:test";
import type { WorkspaceSession } from "@openducktor/contracts";
import {
  defaultSessionPullRequestMergeChoice,
  sessionHasPullRequestMergeChoice,
} from "./session-pull-request-merge-action";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";

const session = (overrides: Partial<WorkspaceSession> = {}): WorkspaceSession =>
  workspaceSessionRecord("chat-1", {
    externalSessionId: "external-1",
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: "/worktrees/chat-1",
      branchName: "feature/chat-1",
      worktreeState: "present",
    },
    generatedTitle: null,
    ...overrides,
  });

describe("session pull request merge choices", () => {
  test("names the global setting in the default choice once it loads", () => {
    expect(defaultSessionPullRequestMergeChoice(undefined).label).toBe("Default");
    expect(defaultSessionPullRequestMergeChoice("archive").label).toBe("Default (Archive session)");
    expect(defaultSessionPullRequestMergeChoice("archive").shortLabel).toBe("Default · Archive");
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

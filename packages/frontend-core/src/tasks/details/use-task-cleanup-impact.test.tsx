import { describe, expect, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { getTaskCleanupImpactFromSessionQueries } from "./use-task-cleanup-impact";
import { agentSessionRecordFixture } from "../../test-support/agent-session-record-fixture";

const makeSession = (overrides: Partial<AgentSessionRecord> = {}) =>
  agentSessionRecordFixture("session-1", { workingDirectory: "/repo", ...overrides });

describe("getTaskCleanupImpactFromSessionQueries", () => {
  test("counts each worktree of the task sessions once and leaves out the repository folder", () => {
    const sessionsIn = (workingDirectories: string[]) => ({
      data: workingDirectories.map((workingDirectory) => makeSession({ workingDirectory })),
      error: null,
      isLoading: false,
      isFetching: false,
    });
    const impact = getTaskCleanupImpactFromSessionQueries(
      "/repo/",
      ["task-1", "task-2"],
      [
        sessionsIn(["/repo", "/repo///", "/repo/worktrees/./task-1", "/repo//worktrees/task-1/"]),
        sessionsIn(["/repo/worktrees/task-2"]),
      ],
    );

    expect(impact).toMatchObject({ managedWorktreeCount: 2, legacyWorktreeCount: 2 });
  });

  test("keeps impact loading while cached session queries refetch", () => {
    const impact = getTaskCleanupImpactFromSessionQueries(
      "/repo",
      ["task-1"],
      [
        {
          data: [
            makeSession({
              externalSessionId: "build-1",
              workingDirectory: "/repo/worktrees/task-1",
            }),
          ],
          error: null,
          isLoading: false,
          isFetching: true,
        },
      ],
    );

    expect(impact).toEqual({
      hasCanonicalWorktree: false,
      managedWorktreeCount: 0,
      legacyWorktreeCount: 0,
      impactError: null,
      isLoadingImpact: true,
      terminalCount: 0,
    });
  });

  test("distinguishes the retained canonical worktree from legacy session worktrees", () => {
    const impact = getTaskCleanupImpactFromSessionQueries(
      "/repo",
      ["task-1"],
      [
        {
          data: [
            makeSession({
              externalSessionId: "canonical-build",
              workingDirectory: "/worktrees/task-1",
            }),
            makeSession({
              externalSessionId: "legacy-qa",
              role: "qa",
              workingDirectory: "/legacy/task-1-qa",
            }),
            makeSession({
              externalSessionId: "legacy-planner",
              role: "planner",
              workingDirectory: "/legacy/task-1-planner",
            }),
          ],
          error: null,
          isLoading: false,
          isFetching: false,
        },
      ],
      [
        {
          data: { workingDirectory: "/worktrees/task-1" },
          error: null,
          isLoading: false,
          isFetching: false,
        },
      ],
    );

    expect(impact).toEqual({
      hasCanonicalWorktree: true,
      managedWorktreeCount: 3,
      legacyWorktreeCount: 2,
      impactError: null,
      isLoadingImpact: false,
      terminalCount: 0,
    });
  });

  test("reports when only legacy worktrees exist", () => {
    const impact = getTaskCleanupImpactFromSessionQueries(
      "/repo",
      ["task-1"],
      [
        {
          data: [
            makeSession({
              externalSessionId: "legacy-build",
              workingDirectory: "/legacy/task-1-build",
            }),
          ],
          error: null,
          isLoading: false,
          isFetching: false,
        },
      ],
      [
        {
          data: null,
          error: null,
          isLoading: false,
          isFetching: false,
        },
      ],
    );

    expect(impact).toMatchObject({
      hasCanonicalWorktree: false,
      legacyWorktreeCount: 1,
    });
  });
});

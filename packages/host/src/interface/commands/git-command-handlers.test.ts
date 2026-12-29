import { invokeHostCommand } from "../../test-support/invoke-host-command";
import type { GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import type { GitService } from "../../application/git/git-service";
import { HostOperationError } from "../../effect/host-errors";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createGitCommandHandlers } from "./git-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

const SNAPSHOT = { hashVersion: 2, statusHash: "0000000000000001", diffHash: "0000000000000002" };
const BRANCH = { name: "feature", detached: false, revision: "a".repeat(40) };

const localChangesFixture = () => ({
  currentBranch: BRANCH,
  fileStatuses: [],
  unstaged: { fileStatuses: [], fileDiffs: [], snapshot: SNAPSHOT },
  staged: { fileStatuses: [], fileDiffs: [], snapshot: SNAPSHOT },
  conflicted: { fileStatuses: [], fileDiffs: [] },
  upstreamAheadBehind: { outcome: "untracked" as const, ahead: 0 },
  snapshot: {
    effectiveWorkingDir: "/worktree",
    targetBranch: "HEAD",
    diffScope: "uncommitted" as const,
    observedAtMs: 1,
    ...SNAPSHOT,
    hashVersion: 1,
  },
});

const createRecordingGitService = () => {
  const calls: Array<{
    method: keyof GitService;
    input: unknown;
  }> = [];
  const promiseService: GitService = {
    cancelClone(destination) {
      calls.push({ method: "cancelClone", input: destination });
      return Effect.succeed(true);
    },
    canonicalizePath(input) {
      calls.push({ method: "canonicalizePath", input });
      return Effect.succeed(input.repoPath);
    },
    getBranches(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "getBranches", input });
          return [{ name: "main", isCurrent: true, isRemote: false }];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getCurrentBranch(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "getCurrentBranch", input });
          return { name: "main", detached: false, revision: "abc123" };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getComparisonTarget(input) {
      calls.push({ method: "getComparisonTarget", input });
      return Effect.succeed({ kind: "available", reference: "origin/main" });
    },
    getStatus(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "getStatus", input });
          return [{ path: "src/main.ts", status: "modified", staged: false }];
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getFilePatch(input) {
      calls.push({ method: "getFilePatch", input });
      return Effect.succeed({ diff: "+line\n", hash: "a".repeat(64), truncated: false });
    },
    getDiff(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "getDiff", input });
          const diffs: GitFileDiff[] = [
            {
              file: "src/main.ts",
              type: "modified",
              additions: 2,
              deletions: 1,
              diff: "@@ -1 +1 @@\n-old\n+new\n",
            },
          ];
          return diffs;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    getWorktreeStatus(input) {
      return Effect.sync(() => {
        calls.push({ method: "getWorktreeStatus", input });
        return {
          currentBranch: { name: "feature/electron", detached: false, revision: "abc123" },
          fileStatuses: [{ path: "src/main.ts", status: "modified", staged: false }],
          fileDiffs: [
            {
              file: "src/main.ts",
              type: "modified",
              additions: 2,
              deletions: 1,
              diff: "@@ -1 +1 @@\n-old\n+new\n",
            },
          ],
          targetAheadBehind: { ahead: 2, behind: 1 },
          upstreamAheadBehind: { outcome: "untracked", ahead: 2 },
          snapshot: {
            effectiveWorkingDir: "/repo",
            targetBranch: "origin/main",
            diffScope: "target",
            observedAtMs: 1,
            hashVersion: 1,
            statusHash: "0000000000000001",
            diffHash: "0000000000000002",
          },
        };
      });
    },
    switchBranch(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "switchBranch", input });
          return { name: "feature/electron", detached: false, revision: "def456" };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    removeWorktree(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "removeWorktree", input });
          return { ok: true };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    commitsAheadBehind(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "commitsAheadBehind", input });
          return { ahead: 3, behind: 2 };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    fetchRemote(input) {
      return Effect.sync(() => {
        calls.push({ method: "fetchRemote", input });
        return { outcome: "fetched", output: "Fetched origin" };
      });
    },
    pullBranch(input) {
      return Effect.sync(() => {
        calls.push({ method: "pullBranch", input });
        return { outcome: "pulled", output: "Fast-forward" };
      });
    },
    getLocalChanges(input) {
      return Effect.sync(() => {
        calls.push({ method: "getLocalChanges", input });
        return localChangesFixture();
      });
    },
    changeSelection(input) {
      return Effect.sync(() => {
        calls.push({ method: "changeSelection", input });
        return { affectedPaths: ["src/main.ts"], localChanges: localChangesFixture() };
      });
    },
    commitStaged(input) {
      return Effect.sync(() => {
        calls.push({ method: "commitStaged", input });
        return { outcome: "no_changes", output: "No staged changes to commit" };
      });
    },
    getHistoryPage(input) {
      return Effect.sync(() => {
        calls.push({ method: "getHistoryPage", input });
        return { outcome: "no_commits" };
      });
    },
    commitAll(input) {
      return Effect.sync(() => {
        calls.push({ method: "commitAll", input });
        return {
          outcome: "committed",
          commitHash: "abc123",
          output: "[feature abc123] Ship Electron host",
        };
      });
    },
    pushBranch(input) {
      return Effect.sync(() => {
        calls.push({ method: "pushBranch", input });
        return {
          outcome: "pushed",
          remote: "origin",
          branch: "feature/electron",
          output: "Pushed",
        };
      });
    },
    rebaseBranch(input) {
      return Effect.sync(() => {
        calls.push({ method: "rebaseBranch", input });
        return {
          outcome: "rebased",
          output: "Successfully rebased",
        };
      });
    },
    rebaseAbort(input) {
      return Effect.sync(() => {
        calls.push({ method: "rebaseAbort", input });
        return {
          outcome: "aborted",
          output: "Successfully aborted rebase",
        };
      });
    },
    abortConflict(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "abortConflict", input });
          return {
            output: "Conflict operation aborted",
          };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  };
  const service: GitService = promiseService;
  return { calls, service };
};
describe("createGitCommandHandlers", () => {
  test("routes read-only git commands to the git service", async () => {
    const { calls, service } = createRecordingGitService();
    const router = createHostCommandRouter({
      handlers: createGitCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "git_get_branches", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
      }),
    ).resolves.toEqual([{ name: "main", isCurrent: true, isRemote: false }]);
    await expect(
      invokeHostCommand(router, "git_get_current_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
      }),
    ).resolves.toEqual({
      name: "main",
      detached: false,
      revision: "abc123",
    });
    await expect(
      invokeHostCommand(router, "git_comparison_target_get", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
        target: { remote: "origin", branch: "main" },
      }),
    ).resolves.toEqual({ kind: "available", reference: "origin/main" });
    await expect(
      invokeHostCommand(router, "git_get_status", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
      }),
    ).resolves.toEqual([{ path: "src/main.ts", status: "modified", staged: false }]);
    await expect(
      invokeHostCommand(router, "git_get_diff", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
      }),
    ).resolves.toEqual([
      {
        file: "src/main.ts",
        type: "modified",
        additions: 2,
        deletions: 1,
        diff: "@@ -1 +1 @@\n-old\n+new\n",
      },
    ]);
    await expect(
      invokeHostCommand(router, "git_get_worktree_status", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
      }),
    ).resolves.toMatchObject({
      currentBranch: { name: "feature/electron" },
      fileDiffs: [{ file: "src/main.ts" }],
    });
    await expect(
      invokeHostCommand(router, "git_commits_ahead_behind", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
      }),
    ).resolves.toEqual({ ahead: 3, behind: 2 });
    await expect(
      invokeHostCommand(router, "git_switch_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        branch: "feature/electron",
        create: true,
      }),
    ).resolves.toEqual({ name: "feature/electron", detached: false, revision: "def456" });
    await expect(
      invokeHostCommand(router, "git_remove_worktree", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        worktreePath: "/worktrees/electron",
        force: true,
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      invokeHostCommand(router, "git_fetch_remote", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
        force: true,
      }),
    ).resolves.toEqual({ outcome: "fetched", output: "Fetched origin" });
    await expect(
      invokeHostCommand(router, "git_pull_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
      }),
    ).resolves.toEqual({ outcome: "pulled", output: "Fast-forward" });
    await expect(
      invokeHostCommand(router, "git_commit_all", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
        message: "Ship Electron host",
      }),
    ).resolves.toEqual({
      outcome: "committed",
      commitHash: "abc123",
      output: "[feature abc123] Ship Electron host",
    });
    await expect(
      invokeHostCommand(router, "git_push_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
        branch: "feature/electron",
        remote: "origin",
        setUpstream: true,
      }),
    ).resolves.toEqual({
      outcome: "pushed",
      remote: "origin",
      branch: "feature/electron",
      output: "Pushed",
    });
    await expect(
      invokeHostCommand(router, "git_rebase_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
        targetBranch: "origin/main",
      }),
    ).resolves.toEqual({
      outcome: "rebased",
      output: "Successfully rebased",
    });
    await expect(
      invokeHostCommand(router, "git_rebase_abort", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
      }),
    ).resolves.toEqual({
      outcome: "aborted",
      output: "Successfully aborted rebase",
    });
    await expect(
      invokeHostCommand(router, "git_abort_conflict", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDir: "/worktree",
        operation: "direct_merge_squash",
      }),
    ).resolves.toEqual({
      output: "Conflict operation aborted",
    });
    await expect(
      invokeHostCommand(router, "git_cancel_clone", {
        runnerId: TEST_RUNNER_ID,
        destination: "/repos/demo",
      }),
    ).resolves.toBe(true);
    expect(calls).toEqual([
      { method: "getBranches", input: { workspaceId: "repo" } },
      { method: "getCurrentBranch", input: { workspaceId: "repo" } },
      {
        method: "getComparisonTarget",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          target: { remote: "origin", branch: "main" },
        },
      },
      { method: "getStatus", input: { workspaceId: "repo" } },
      { method: "getDiff", input: { workspaceId: "repo", targetBranch: "origin/main" } },
      {
        method: "getWorktreeStatus",
        input: { workspaceId: "repo", targetBranch: "origin/main", diffScope: "target" },
      },
      {
        method: "commitsAheadBehind",
        input: { workspaceId: "repo", targetBranch: "origin/main" },
      },
      {
        method: "switchBranch",
        input: {
          workspaceId: "repo",
          branch: "feature/electron",
          create: true,
        },
      },
      {
        method: "removeWorktree",
        input: {
          workspaceId: "repo",
          worktreePath: "/worktrees/electron",
          force: true,
        },
      },
      {
        method: "fetchRemote",
        input: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          targetBranch: "origin/main",
          force: true,
        },
      },
      {
        method: "pullBranch",
        input: { workspaceId: "repo", workingDir: "/worktree" },
      },
      {
        method: "commitAll",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          message: "Ship Electron host",
        },
      },
      {
        method: "pushBranch",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          branch: "feature/electron",
          remote: "origin",
          setUpstream: true,
        },
      },
      {
        method: "rebaseBranch",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          targetBranch: "origin/main",
        },
      },
      {
        method: "rebaseAbort",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
        },
      },
      {
        method: "abortConflict",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          operation: "direct_merge_squash",
        },
      },
      { method: "cancelClone", input: "/repos/demo" },
    ]);
  });
  test("passes the refresh ID of a branch read and rejects a malformed one", async () => {
    const { calls, service } = createRecordingGitService();
    const router = createHostCommandRouter({
      handlers: createGitCommandHandlers(service),
    });
    await invokeHostCommand(router, "git_get_current_branch", {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
      readContext: { refreshId: "refresh" },
    });
    expect(calls).toEqual([
      {
        method: "getCurrentBranch",
        input: {
          workspaceId: "repo",
          workingDir: "/worktree",
          readContext: { refreshId: "refresh" },
        },
      },
    ]);
    await expect(
      invokeHostCommand(router, "git_get_current_branch", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        readContext: { refreshId: "" },
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  test("rejects malformed git command inputs before calling the service", async () => {
    const { calls, service } = createRecordingGitService();
    const router = createHostCommandRouter({
      handlers: createGitCommandHandlers(service),
    });
    await expect(
      router.dispatch("git_get_worktree_status", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
        diffScope: "all",
      }),
    ).rejects.toThrow("diffScope must be either 'target' or 'uncommitted', got: all");
    await expect(
      invokeHostCommand(router, "git_commits_ahead_behind", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        targetBranch: " ",
      }),
    ).rejects.toThrow("targetBranch is required.");
    await expect(router.dispatch("git_get_branches")).rejects.toThrow(
      "Git command input must be an object.",
    );
    expect(calls).toEqual([]);
  });
  test("routes local change, staged commit, and history commands with contract inputs", async () => {
    const { calls, service } = createRecordingGitService();
    const router = createHostCommandRouter({
      handlers: createGitCommandHandlers(service),
    });
    await invokeHostCommand(router, "git_get_local_changes", {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
    });
    const selection = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
      expectedBranch: BRANCH,
      snapshots: { unstaged: SNAPSHOT, staged: SNAPSHOT },
      action: "stage",
      group: "unstaged",
      selection: { kind: "hunk", filePath: "src/main.ts", hunkIndex: 1 },
    } as const;
    await expect(invokeHostCommand(router, "git_change_selection", selection)).resolves.toEqual({
      affectedPaths: ["src/main.ts"],
      localChanges: localChangesFixture(),
    });
    await invokeHostCommand(router, "git_commit_staged", {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
      message: "Ship staged work",
      expectedBranch: BRANCH,
      stagedSnapshot: SNAPSHOT,
    });
    await invokeHostCommand(router, "git_get_history_page", {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
      targetReference: "refs/remotes/origin/main",
      expectedBranch: BRANCH,
    });
    await invokeHostCommand(router, "git_commit_all", {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      message: "Ship all",
      expectedBranch: BRANCH,
    });
    expect(calls.map((call) => call.method)).toEqual([
      "getLocalChanges",
      "changeSelection",
      "commitStaged",
      "getHistoryPage",
      "commitAll",
    ]);
    expect(calls[1]?.input).toEqual(selection);
    expect(calls[4]?.input).toEqual({
      workspaceId: "repo",
      message: "Ship all",
      expectedBranch: BRANCH,
    });
  });
  test("rejects change selections whose action does not fit the group", async () => {
    const { calls, service } = createRecordingGitService();
    const router = createHostCommandRouter({
      handlers: createGitCommandHandlers(service),
    });
    const request = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      expectedBranch: BRANCH,
      snapshots: { unstaged: SNAPSHOT, staged: SNAPSHOT },
      selection: { kind: "file", filePath: "src/main.ts" },
    } as const;
    await expect(
      invokeHostCommand(router, "git_change_selection", {
        ...request,
        action: "stage",
        group: "staged",
      }),
    ).rejects.toThrow("Stage applies only to unstaged changes.");
    await expect(
      invokeHostCommand(router, "git_change_selection", {
        ...request,
        action: "unstage",
        group: "unstaged",
      }),
    ).rejects.toThrow("Unstage applies only to staged changes.");
    await expect(
      invokeHostCommand(router, "git_change_selection", {
        ...request,
        action: "discard",
        group: "unstaged",
        selection: { kind: "all" },
      }),
    ).rejects.toThrow("Discard applies to one file or one chunk.");
    expect(calls).toEqual([]);
  });
});

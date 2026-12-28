import {
  createClaudeSessionMetadataTestDouble,
  createExistingPathsFilesystemTestDouble,
  createFilesystemPortTestDouble,
  createWorktreeFilePortTestDouble,
  noWorktreeOwners,
} from "../../test-support/service-test-doubles";
import type { TaskWorkflowAssignment } from "../../ports/task-workflow-port";
import { createTaskWorktreeOwnerReader } from "../workspaces/task-worktree-owner-reader";
import type {
  AgentSessionLiveSnapshot,
  DirectMergeRecord,
  TaskMetadataPayload,
} from "@openducktor/contracts";
import { createDefaultGlobalConfig } from "../../config/global-config";
import type { WorktreeOwnershipChat } from "../../ports/workspace-session-store-port";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { createRuntimeTaskActivityGuard } from "./runtime-task-activity-guard";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import type { TaskWorktreeOwnerReader } from "../../ports/task-worktree-owner-port";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createBuildStartWorktreeFiles,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createRuntimeRegistryPort,
  createTaskService,
  extendGitPort,
  task,
} from "./test-support/task-workflow-harness";
import { createTestWorktreeOwnerPaths } from "../../test-support/worktree-bases";
import { serviceOnTestRunner } from "../../test-support/test-runner";

type StoredTaskCard = import("@openducktor/contracts").TaskCard & TaskWorkflowAssignment;

const repoPath = "/repo";
const worktreePath = "/worktrees/repo/task-1";
const buildSession = createAgentSessionRecord({
  externalSessionId: "build-1",
  workingDirectory: worktreePath,
});
const buildRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: worktreePath,
  externalSessionId: buildSession.externalSessionId,
};
const missingDirectoryReason =
  "OpenCode could not restore the linked conversation for conversation 'build-1'. The linked working directory is unavailable. Restore the linked worktree or directory, then retry. The saved link is unchanged.";
const mergeInput = {
  workspaceId: "repo",
  taskId: "task-1",
  input: {
    mergeMethod: "merge_commit" as const,
    removeWorktree: true,
    expected: {
      taskStatus: "ai_review" as const,
      sourceBranch: "odt/task-1",
      targetBranch: { branch: "main" },
    },
  },
};
const deleteInput = { workspaceId: "repo", taskId: "task-1", deleteSubtasks: false };
const deletePreviewInput = {
  workspaceId: "repo",
  taskIds: ["task-1"],
  operation: "delete" as const,
};

/**
 * Live session state as the OpenCode adapter keeps it: a session stays until a release. A later
 * runtime read cannot read a session whose working directory is gone, so it marks its status
 * unavailable and keeps the session.
 */
const createLiveSessions = (existingPaths: ReadonlySet<string>) => {
  const snapshots = new Map<string, AgentSessionLiveSnapshot>([
    [
      agentSessionRefKey(buildRef),
      {
        ref: buildRef,
        activity: "idle",
        title: "Builder",
        startedAt: buildSession.startedAt,
        pendingApprovals: [],
        pendingQuestions: [],
        contextUsage: null,
      },
    ],
  ]);
  const service: Pick<AgentSessionLiveStateService, "list" | "releaseSession" | "stopSession"> = {
    stopSession: () => Effect.die(new Error("No session in this test has a goal.")),
    list: (input) =>
      Effect.sync(() =>
        [...snapshots.values()].filter(
          (snapshot) =>
            snapshot.ref.runnerId === input.runnerId &&
            snapshot.ref.workspaceId === input.workspaceId,
        ),
      ),
    releaseSession: (input) =>
      Effect.sync(() => {
        snapshots.delete(agentSessionRefKey(input));
      }),
  };
  return {
    service,
    sessionCount: () => snapshots.size,
    refresh: () => {
      for (const [key, snapshot] of snapshots) {
        if (!existingPaths.has(snapshot.ref.workingDirectory)) {
          snapshots.set(key, { ...snapshot, statusUnavailableReason: missingDirectoryReason });
        }
      }
    },
  };
};

const createHarness = (worktreeOwners: TaskWorktreeOwnerReader = noWorktreeOwners) => {
  const calls: unknown[] = [];
  const existingPaths = new Set([repoPath, worktreePath]);
  const settingsConfig = createBuildSettingsConfig();
  const filesystem = createExistingPathsFilesystemTestDouble(existingPaths);
  const live = createLiveSessions(existingPaths);
  let current: StoredTaskCard = task({ status: "ai_review" });
  let directMerge: DirectMergeRecord | null = null;
  let deleted = false;
  const gitPort = createDirectMergeGitPort({
    calls,
    currentBranches: {
      [repoPath]: { name: "main", detached: false, revision: "a".repeat(40) },
      [worktreePath]: { name: "odt/task-1", detached: false },
    },
  });
  const service = createTaskService({
    taskActivityGuard: serviceOnTestRunner(
      createRuntimeTaskActivityGuard({
        hasUnresolvedTaskHandoff: () => false,
        runtimeRegistry: createRuntimeRegistryPort({
          probeSessionStatus: () => Effect.succeed({ supported: true, hasLiveSession: false }),
        }),
        sessionService: live.service,
        readSessionRootRefs: () =>
          Effect.succeed([
            {
              ...buildRef,
              sessionScope: {
                kind: "workflow",
                workspaceId: "repo",
                taskId: "task-1",
                role: "build",
              },
            },
          ]),
      }),
    ),
    gitPort: extendGitPort(gitPort, {
      suggestedSquashCommitMessage: () => Effect.succeed("Merge task"),
      getWorktreeStatusSummaryData: () =>
        Effect.succeed({
          currentBranch: { name: "odt/task-1", detached: false },
          fileStatuses: [],
          fileStatusCounts: { total: 0, staged: 0, unstaged: 0 },
          targetAheadBehind: { ahead: 1, behind: 0 },
          upstreamAheadBehind: { outcome: "untracked", ahead: 1 },
        }),
      mergeBranch: () => Effect.succeed({ outcome: "merged", output: "merged" }),
      removeWorktree: (repo, path, force) =>
        gitPort.removeWorktree(repo, path, force).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              existingPaths.delete(path);
            }),
          ),
        ),
    }),
    settingsConfig,
    filesystem,
    worktreeOwners,
    worktreeFiles: createBuildStartWorktreeFiles(calls),
    taskWorktreeService: {
      getTaskWorktree: () =>
        Effect.sync(() =>
          existingPaths.has(worktreePath) ? { workingDirectory: worktreePath } : null,
        ),
    },
    workspaceSettingsService: createBuildWorkspaceSettingsService({
      workspaceId: "repo",
      repoPath,
      hooks: { beforeWorktreeRemoval: [] },
      defaultTargetBranch: { branch: "main" },
    }),
    taskStore: {
      listTasks: () => Effect.sync(() => (deleted ? [] : [current])),
      getTaskMetadata: () =>
        Effect.sync(() => {
          const metadata: TaskMetadataPayload = {
            artifacts: {},
            agentSessions: [buildSession],
          };
          if (directMerge) metadata.directMerge = directMerge;
          return metadata;
        }),
      setDirectMerge: (input) =>
        Effect.sync(() => {
          directMerge = input.directMerge;
          return true;
        }),
      transitionTask: ({ status }) =>
        Effect.sync(() => {
          current = { ...current, status };
          return current;
        }),
      deleteTask: () =>
        Effect.sync(() => {
          deleted = true;
          return true;
        }),
    },
  });
  return { calls, existingPaths, live, service, isDeleted: () => deleted };
};

describe("task deletion after Approve", () => {
  test("deletes a task after Approve removed its worktree", async () => {
    const harness = createHarness();

    const merged = await Effect.runPromise(harness.service.directMerge(mergeInput));
    expect(merged).toMatchObject({ outcome: "completed", task: { status: "closed" } });
    expect(harness.existingPaths.has(worktreePath)).toBe(false);
    // The merge released the session with its worktree, so a later runtime read finds no
    // session to mark as unavailable.
    harness.live.refresh();
    expect(harness.live.sessionCount()).toBe(0);

    const preview = await Effect.runPromise(harness.service.getTaskStopImpact(deletePreviewInput));
    // The preview counts no worktree: Approve removed it.
    expect(preview).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 0 });
    await Effect.runPromise(harness.service.deleteTask(deleteInput));
    expect(harness.isDeleted()).toBe(true);
  });

  test("blocks the delete of a task while an imported chat works in its worktree through an alias", async () => {
    // An imported OpenCode chat keeps the symlink path that the user gave.
    const aliasPath = "/alias/task-1";
    const chat: WorktreeOwnershipChat = {
      workspaceId: "repo",
      id: "chat-1",
      runtimeKind: "opencode",
      externalSessionId: "ses_chat",
      workingDirectory: aliasPath,
      generatedTitle: "Hi",
      manualTitle: null,
      archivedAt: null,
    };
    const harness = createHarness(
      createTaskWorktreeOwnerReader({
        checkoutSettings: { readConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
        ownerPaths: createTestWorktreeOwnerPaths({
          filesystem: createFilesystemPortTestDouble({ exists: () => Effect.succeed(true) }),
          worktreeFiles: createWorktreeFilePortTestDouble({
            resolveWorktreeRemovalPath: (path) =>
              Effect.succeed(path === aliasPath ? worktreePath : path),
          }),
        }),
        store: { listForWorktreeOwnership: () => Effect.succeed([chat]) },
        taskOwnership: { listOpenTasksForWorktreeOwnership: () => Effect.succeed([]) },
        claudeSessionMetadata: createClaudeSessionMetadataTestDouble(() => Effect.succeed(null)),
      }),
    );

    const deletion = await Effect.runPromise(Effect.flip(harness.service.deleteTask(deleteInput)));
    expect(deletion.message).toBe(
      "Cannot delete task task-1 because others still need its worktree. Saved sessions work in a removed worktree: “Hi”. Archive these sessions first.",
    );
    expect(harness.isDeleted()).toBe(false);
    expect(harness.existingPaths.has(worktreePath)).toBe(true);
    expect(harness.calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
  });

  test("blocks the delete of a task whose worktree went missing outside the workflow", async () => {
    const harness = createHarness();
    // The user removed the worktree, so the session keeps its live state and its status is unknown.
    harness.existingPaths.delete(worktreePath);
    harness.live.refresh();

    const preview = await Effect.runPromise(
      Effect.flip(harness.service.getTaskStopImpact(deletePreviewInput)),
    );
    expect(preview.message).toBe(
      `Cannot establish safe activity for linked session build-1: ${missingDirectoryReason}`,
    );
    const deletion = await Effect.runPromise(Effect.flip(harness.service.deleteTask(deleteInput)));
    expect(deletion.message).toContain(
      `Cannot establish safe activity for linked session build-1: ${missingDirectoryReason}`,
    );
    expect(harness.isDeleted()).toBe(false);
    expect(harness.calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
    expect(harness.live.sessionCount()).toBe(1);
  });
});

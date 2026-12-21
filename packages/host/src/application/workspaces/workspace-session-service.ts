import { createWorkspaceSessionArchive } from "./workspace-session-archive";
import { requireLaunchModel } from "../runtimes/runtime-model-selection";
import { requireShared } from "./shared-repo-settings-reads";
import {
  createWorkspaceSessionFork,
  type WorkspaceSessionForkDependencies,
} from "./workspace-session-fork";
import {
  createWorkspaceSessionStart,
  type WorkspaceSessionStartDependencies,
} from "./workspace-session-start";
import {
  createWorkspaceSessionRestore,
  type WorkspaceSessionRestoreDependencies,
} from "./workspace-session-restore";
import {
  type WorkspaceSession,
  type AgentSessionModelSelection,
  type AgentSessionLiveRef,
  type WorkspaceSessionRefInput,
  type WorkspaceSessionSetDraftMcpServersInput,
  type WorkspaceSessionSetPullRequestMergeActionInput,
  type WorkspaceSessionSetTargetBranchInput,
  WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE,
  workspaceSessionAllowsTargetBranch,
  workspaceSessionWorktreeBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import type { TerminalService } from "../terminals/terminal-service";
import { runtimeTitleWithManualTitle } from "../../domain/workspace-sessions/workspace-session-title";
import {
  repositoryScopeForSession,
  resolveWorkspaceSessionSystemPrompt,
} from "../../domain/workspace-sessions/workspace-session-role";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import type { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import type { BrowserOwnerCleanupPort } from "../browser/browser-owner-cleanup";
import { createWorkspaceSessionRecordReader } from "./workspace-session-record-reader";
import { type WorkspaceSessionTargetDependencies } from "./workspace-session-target";
import { readWorkspaceSessionArchivePreview } from "./workspace-session-worktree-lifecycle";

import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { planNativeRename, syncsTitleAfterTurn } from "./workspace-session-runtime-title-sync";
import { readWorktreeOwners } from "./workspace-session-worktree-owners";
import { listWorkspaceSessionWorktrees } from "./workspace-session-existing-worktree";
import type { TaskOwnershipReader } from "../../ports/task-repository-ports";
import type { ClaudeSessionMetadataPort } from "../../ports/claude-session-metadata-port";
import type { CheckoutSettingsReads } from "../../ports/settings-config-port";
import type { WorktreeOwnerPathsPort } from "../../ports/task-cleanup-port";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";

export type WorkspaceSessionServiceDependencies = WorkspaceSessionTargetDependencies &
  WorkspaceSessionForkDependencies &
  WorkspaceSessionStartDependencies &
  WorkspaceSessionRestoreDependencies & {
    lifecycle: TaskSessionLifecycleCoordinator;
    operationGate: ReturnType<typeof createWorkspaceSessionOperationGate>;
    subagents?: Pick<
      import("../subagents/subagent-coordinator").SubagentCoordinator,
      "hasWork" | "withOwnerCleanup"
    >;
    hasUnresolvedHandoff: (ref: WorkspaceSessionStoreRef) => boolean;
    /** Tells if messages of a native session wait in its queue. */
    hasQueuedMessages: (ref: AgentSessionLiveRef) => boolean;
    sessionTitleGate: ReturnType<typeof createWorkspaceSessionOperationGate>;
    isTitleSyncPending: (ref: AgentSessionLiveRef) => boolean;
    store: WorkspaceSessionStorePort;
    taskOwnership: Pick<TaskOwnershipReader, "listOpenTasksForWorktreeOwnership">;
    /** The settings with the checkouts of the runner, for the owners of a worktree. */
    checkoutSettings: Pick<CheckoutSettingsReads, "readConfig">;
    /** Resolves the paths of one owner read on the runner of the worktrees, in one call. */
    ownerPaths: WorktreeOwnerPathsPort;
    claudeSessionMetadata: ClaudeSessionMetadataPort;
    terminalService: Pick<TerminalService, "acquireWorkspaceSessionCleanup">;
    browserTabs: BrowserOwnerCleanupPort;
    settings: Pick<WorkspaceSettingsService, "readRepoSettings" | "listCustomAgentRoles">;
    live: Pick<
      AgentSessionLiveStateService,
      "resumeSession" | "read" | "stopSession" | "releaseSession" | "updateSessionTitle"
    >;
  };

export const createWorkspaceSessionService = (
  dependencies: WorkspaceSessionServiceDependencies,
) => {
  const { store, settings, live, git, operationGate, sessionTitleGate } = dependencies;
  const { scopeFor, recordFor } = createWorkspaceSessionRecordReader({ settings, git, store });
  const startSession = createWorkspaceSessionStart(dependencies);
  const { archive, archiveOnMergedPullRequest } = createWorkspaceSessionArchive(dependencies);

  return {
    fork: createWorkspaceSessionFork(dependencies),
    listIds: (workspaceId: string) => scopeFor(workspaceId).pipe(Effect.flatMap(store.listIds)),
    listActive: (workspaceId: string) =>
      scopeFor(workspaceId).pipe(Effect.flatMap(store.listActive)),
    listArchived: (workspaceId: string) =>
      scopeFor(workspaceId).pipe(Effect.flatMap(store.listArchived)),
    get: (input: WorkspaceSessionRefInput) =>
      recordFor(input).pipe(Effect.map(({ session }) => session)),
    listWorktrees: (workspaceId: string) =>
      scopeFor(workspaceId).pipe(
        Effect.flatMap(({ repoPath }) => listWorkspaceSessionWorktrees(dependencies, repoPath)),
      ),
    start: (input: WorkspaceSessionRefInput) =>
      startSession(input).pipe(
        Effect.flatMap((started) => {
          if (started.runtimeSession) return Effect.succeed(started);
          const session = started.session;
          return scopeFor(input.workspaceId).pipe(
            Effect.flatMap(() =>
              live.resumeSession({
                runnerId: session.runnerId,
                workspaceId: input.workspaceId,
                runtimeKind: session.runtimeKind,
                workingDirectory: session.executionTarget.workingDirectory,
                externalSessionId: session.externalSessionId!,
                sessionScope: repositoryScopeForSession(
                  input.workspaceId,
                  session.roleSnapshot?.id,
                ),
                resumeMode: "reattach",
                model: session.selectedModel ?? undefined,
                systemPrompt: resolveWorkspaceSessionSystemPrompt(session.roleSnapshot),
              }),
            ),
            Effect.flatMap((runtimeSession) =>
              recordFor(input).pipe(Effect.map(({ session }) => ({ session, runtimeSession }))),
            ),
          );
        }),
      ),
    setDraftModel: (
      input: WorkspaceSessionRefInput & { selectedModel: AgentSessionModelSelection },
    ) =>
      operationGate.run(
        input,
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          if (session.externalSessionId !== null || session.archivedAt !== null) {
            return yield* new HostValidationError({
              field: "sessionId",
              message: "Only an active draft can change its saved model.",
            });
          }
          yield* requireLaunchModel(
            dependencies,
            {
              runnerId: session.runnerId,
              workspaceId: input.workspaceId,
              runtimeKind: input.selectedModel.runtimeKind,
              runtimeProfileId: input.selectedModel.runtimeProfileId ?? session.runtimeProfileId,
              workingDirectory: session.executionTarget.workingDirectory,
            },
            input.selectedModel,
          );
          return yield* store.setSelectedModel({ ...ref, selectedModel: input.selectedModel });
        }),
      ),
    setDraftMcpServers: (input: WorkspaceSessionSetDraftMcpServersInput) =>
      operationGate.run(
        input,
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          if (session.externalSessionId !== null || session.archivedAt !== null) {
            return yield* new HostValidationError({
              field: "sessionId",
              message: "Only an active draft can change its saved MCP servers.",
            });
          }
          const { effectiveOverrides } = yield* dependencies.sessionMcp.resolveStrict({
            workspaceId: ref.workspaceId,
            runtimeKind: session.runtimeKind,
            runtimeProfileId: session.runtimeProfileId,
            sessionDirectory: session.executionTarget.workingDirectory,
            overrides: input.mcpServerOverrides,
            inheritedOverrides: session.mcpServerOverrides,
          });
          return yield* store.setMcpServerOverrides({
            ...ref,
            mcpServerOverrides: effectiveOverrides ?? null,
          });
        }),
      ),
    setTargetBranch: (input: WorkspaceSessionSetTargetBranchInput) =>
      operationGate.run(
        input,
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          // Restore of a removed worktree needs the target, so that chat can change it.
          if (session.archivedAt !== null && !hasRemovedWorktree(session)) {
            return yield* new HostValidationError({
              field: "sessionId",
              message: "Restore this Workspace Session before changing its target branch.",
            });
          }
          if (
            !workspaceSessionAllowsTargetBranch(session.executionTarget.kind, input.targetBranch)
          ) {
            return yield* new HostValidationError({
              field: "targetBranch",
              message: WORKSPACE_SESSION_UPSTREAM_TARGET_MESSAGE,
            });
          }
          return yield* store.setTargetBranch({ ...ref, targetBranch: input.targetBranch });
        }),
      ),
    rename: (input: WorkspaceSessionRefInput & { manualTitle: string | null }) =>
      operationGate.run(
        input,
        Effect.uninterruptible(
          sessionTitleGate.run(
            input,
            Effect.gen(function* () {
              const { ref, session } = yield* recordFor(input);
              if (session.archivedAt !== null)
                return yield* Effect.fail(
                  new HostValidationError({
                    message: "Restore this Workspace Session before renaming it.",
                    field: "sessionId",
                  }),
                );
              const nextTitle = runtimeTitleWithManualTitle(session, input.manualTitle);
              if (session.externalSessionId !== null && nextTitle === null) {
                return yield* Effect.fail(
                  new HostValidationError({
                    message:
                      "This session has no generated title. Send a message first, or enter a name.",
                    field: "manualTitle",
                  }),
                );
              }
              const plannedRename = planNativeRename(session, nextTitle, {
                resendUnchanged: true,
              });
              // Codex may write the native name before it reports a failed rename.
              // Keep the saved title so the next attach or rename can try again.
              const saved = yield* Effect.result(
                store.rename({ ...ref, manualTitle: input.manualTitle }),
              );
              if (saved._tag === "Failure") return yield* Effect.fail(saved.failure);
              if (plannedRename === null) return saved.success;
              if (
                syncsTitleAfterTurn(session.runtimeKind) &&
                dependencies.isTitleSyncPending({
                  runnerId: session.runnerId,
                  workspaceId: ref.workspaceId,
                  runtimeKind: session.runtimeKind,
                  externalSessionId: plannedRename.externalSessionId,
                  workingDirectory: session.executionTarget.workingDirectory,
                })
              )
                return saved.success;
              const renamed = yield* Effect.result(
                live.updateSessionTitle({
                  runnerId: session.runnerId,
                  workspaceId: ref.workspaceId,
                  runtimeKind: session.runtimeKind,
                  workingDirectory: session.executionTarget.workingDirectory,
                  ...plannedRename,
                }),
              );
              if (renamed._tag === "Success") return saved.success;
              if (session.runtimeKind === "codex") {
                return yield* new HostOperationError({
                  operation: "workspaceSession.rename",
                  message: `Could not sync this Workspace Session title to Codex. The saved title remains. Reattach this session or rename it to retry. ${renamed.failure.message}`,
                  cause: renamed.failure,
                });
              }
              const restored = yield* Effect.result(
                store.setPersistedTitle({ ...ref, manualTitle: session.manualTitle }),
              );
              if (restored._tag === "Failure") {
                return yield* Effect.fail(
                  new HostOperationError({
                    operation: "workspaceSession.rename.persist",
                    message: `${renamed.failure.message} Restoring the saved title also failed: ${restored.failure.message}`,
                    cause: { runtimeFailure: renamed.failure, storeFailure: restored.failure },
                    details: {
                      ref,
                      runtimeFailure: renamed.failure,
                      storeFailure: restored.failure,
                    },
                  }),
                );
              }
              return yield* Effect.fail(renamed.failure);
            }),
          ),
        ),
      ),
    setPullRequestMergeAction: (input: WorkspaceSessionSetPullRequestMergeActionInput) =>
      operationGate.run(
        input,
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          if (session.archivedAt !== null)
            return yield* new HostValidationError({
              field: "sessionId",
              message: "Restore this Workspace Session before changing its pull request choice.",
            });
          if (workspaceSessionWorktreeBranch(session) === null)
            return yield* new HostValidationError({
              field: "sessionId",
              message: "Only a session that works in a worktree with a branch has a pull request.",
            });
          return yield* store.setPullRequestMergeAction({
            ...ref,
            pullRequestMergeAction: input.pullRequestMergeAction,
          });
        }),
      ),
    archivePreview: (input: WorkspaceSessionRefInput) =>
      Effect.gen(function* () {
        const { ref, session } = yield* recordFor(input);
        yield* store.listSideChatIds(ref);
        if (session.executionTarget.kind !== "local_worktree") {
          return yield* new HostValidationError({
            field: "sessionId",
            message: "This Workspace Session does not have a worktree.",
          });
        }
        // The archive protects the repository default branch from deletion.
        const config = yield* requireShared(
          yield* settings.readRepoSettings(input.workspaceId),
          DEFAULT_TARGET_SETTINGS,
        );
        const { owners, preview } = yield* Effect.all(
          {
            owners: readWorktreeOwners(dependencies, ref, session),
            preview: readWorkspaceSessionArchivePreview(
              dependencies,
              { ...config, repoPath: ref.repoPath },
              session.executionTarget,
            ),
          },
          { concurrency: 2 },
        );
        return { ...preview, ...owners };
      }),
    archive,
    archiveOnMergedPullRequest,
    restore: createWorkspaceSessionRestore(dependencies),
  };
};

export type WorkspaceSessionService = ReturnType<typeof createWorkspaceSessionService>;

const hasRemovedWorktree = (
  session: WorkspaceSession,
): session is WorkspaceSession & {
  executionTarget: Extract<WorkspaceSession["executionTarget"], { kind: "local_worktree" }>;
} =>
  session.executionTarget.kind === "local_worktree" &&
  session.executionTarget.worktreeState === "removed";

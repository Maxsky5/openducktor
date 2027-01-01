import type {
  AgentSessionLiveRef,
  SessionPullRequestMergeAction,
  WorkspaceSession,
  WorkspaceSessionArchiveInput,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import {
  backgroundStep,
  planBackgroundSteps,
} from "../operation-progress/background-operation-progress";
import {
  type BrowserOwnerCleanupPort,
  closeOwnerBrowserTabs,
} from "../browser/browser-owner-cleanup";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type { TerminalService } from "../terminals/terminal-service";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import {
  type MergedWorktreePlan,
  type MergedWorktreePlanDependencies,
  planMergedWorktreeRemoval,
} from "./workspace-session-merged-worktree";
import {
  type ArchiveAgentDependencies,
  readWorkspaceSessionAgents,
  releaseWorkspaceSessionAgents,
} from "./workspace-session-archive-agents";
import type { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import {
  createWorkspaceSessionRecordReader,
  type WorkspaceSessionRecordReaderDependencies,
} from "./workspace-session-record-reader";
import { acquireWorkspaceSessionTerminalCleanup } from "./workspace-session-terminal-cleanup";
import {
  readWorkspaceSessionArchivePreview,
  removeWorkspaceSessionWorktree,
} from "./workspace-session-worktree-lifecycle";
import { isWorktreeChanged, worktreeChanged } from "./workspace-session-worktree-changed";
import { requireNoWorktreeOwners } from "./workspace-session-worktree-owners";

export type WorkspaceSessionArchiveDependencies = WorkspaceSessionRecordReaderDependencies &
  MergedWorktreePlanDependencies &
  ArchiveAgentDependencies & {
    lifecycle: Pick<TaskSessionLifecycleCoordinator, "acquireWorktreeLifecycle">;
    operationGate: Pick<ReturnType<typeof createWorkspaceSessionOperationGate>, "run">;
    store: Pick<WorkspaceSessionStorePort, "archive" | "listSideChatIds" | "setExecutionTarget">;
    /** The global merge action, for a session without its own choice. */
    settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
    hasUnresolvedHandoff: (ref: WorkspaceSessionStoreRef) => boolean;
    /** Tells if messages of a native session wait in its queue. */
    hasQueuedMessages: (ref: AgentSessionLiveRef) => boolean;
    terminalService: Pick<TerminalService, "acquireWorkspaceSessionCleanup">;
    browserTabs: BrowserOwnerCleanupPort;
  };

type MergedPullRequestArchiveInput = WorkspaceSessionRefInput & {
  /** The choice that the pass read. The archive skips a session whose choice is another one now. */
  action: Exclude<SessionPullRequestMergeAction, "keep">;
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null;
};

/**
 * The manual archive of a Workspace Session, and the archive after its pull request merged, which no
 * user confirms.
 */
export const createWorkspaceSessionArchive = (
  dependencies: WorkspaceSessionArchiveDependencies,
) => {
  const { store, settings, operationGate } = dependencies;
  const { recordFor } = createWorkspaceSessionRecordReader(dependencies);

  /** A session and its side chats, the session first. */
  const readFamily = <Ref extends WorkspaceSessionStoreRef>(ref: Ref) =>
    store
      .listSideChatIds(ref)
      .pipe(Effect.map((ids) => [ref, ...ids.map((sessionId) => ({ ...ref, sessionId }))]));

  /**
   * Archives a session. The caller holds its operation gate. `provedHeadOid` is the last commit of
   * the branch that an archive without a user proved safe to delete with its worktree.
   */
  const archiveInGate = (input: WorkspaceSessionArchiveInput, provedHeadOid?: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ref, session } = yield* recordFor(input);
        if (session.archivedAt !== null) return { kind: "archived" as const, session };
        const family = yield* readFamily(ref);
        const children = family.slice(1);
        const archive = Effect.gen(function* () {
          yield* planBackgroundSteps(
            { id: "terminals", label: "Stop session terminals" },
            { id: "browser-tabs", label: "Close session browser tabs" },
            ...(input.removeWorktree
              ? [
                  { id: "worktrees", label: "Remove worktree" },
                  { id: "branches", label: "Delete local branch" },
                ]
              : []),
            { id: "chat-archive", label: "Move to archived sessions" },
          );
          if (family.some(dependencies.hasUnresolvedHandoff))
            return yield* new HostValidationError({
              field: "handoff",
              message:
                "A runtime switch in this session is not confirmed. Use Check delivery in the session, then archive it again.",
            });
          let target = session.executionTarget;
          let worktreePath = target.workingDirectory;
          // A removal protects the repository default branch from deletion.
          let removalConfig: Parameters<typeof removeWorkspaceSessionWorktree>[1] | null = null;
          if (input.removeWorktree) {
            worktreePath = yield* dependencies.worktreeFiles.resolveWorktreeRemovalPath(
              target.workingDirectory,
            );
            yield* dependencies.lifecycle.acquireWorktreeLifecycle([worktreePath]);
            if (target.kind !== "local_worktree") {
              return yield* new HostValidationError({
                field: "removeWorktree",
                message: "Cannot remove a repository checkout when archiving a session.",
              });
            }
            removalConfig = {
              ...(yield* requireShared(
                yield* settings.readRepoSettings(input.workspaceId),
                DEFAULT_TARGET_SETTINGS,
              )),
              repoPath: ref.repoPath,
            };
            yield* requireNoWorktreeOwners(dependencies, ref, session);
            const preview = yield* readWorkspaceSessionArchivePreview(
              dependencies,
              removalConfig,
              target,
            );
            // Only a user can confirm the loss of changes that came after the first check.
            if (
              provedHeadOid !== undefined &&
              (preview.hasUncommittedChanges ||
                preview.branchName !== input.worktreeConfirmation?.branchName)
            )
              return yield* worktreeChanged();
            if (
              !input.worktreeConfirmation ||
              input.worktreeConfirmation.workingDirectory !== target.workingDirectory ||
              input.worktreeConfirmation.branchName !== preview.branchName
            ) {
              return yield* new HostValidationError({
                field: "worktreeConfirmation",
                message:
                  "The worktree or branch changed. Archive the session again to confirm the current branch.",
              });
            }
            target = { ...target, branchName: preview.branchName };
          }
          const agents = yield* releaseWorkspaceSessionAgents(
            dependencies,
            family,
            session,
            input.confirmStop,
          );
          if (agents === "busy") return { kind: "busy" as const, hasSideChats: family.length > 1 };
          yield* backgroundStep(
            { id: "terminals", label: "Stop session terminals" },
            Effect.forEach(family, (member) =>
              acquireWorkspaceSessionTerminalCleanup(dependencies.terminalService, member),
            ).pipe(
              Effect.map((results) => ({
                closedTerminalIds: results.flatMap((result) => result.closedTerminalIds),
              })),
            ),
            ({ closedTerminalIds }) =>
              closedTerminalIds.length > 0 && { details: closedTerminalIds },
          );
          yield* backgroundStep(
            { id: "browser-tabs", label: "Close session browser tabs" },
            closeOwnerBrowserTabs(
              dependencies.browserTabs,
              family.map(({ workspaceId, sessionId }) => ({
                kind: "workspace_session" as const,
                workspaceId,
                sessionId,
              })),
              "workspaceSession.archive.browser_tabs",
            ),
            (closed) => closed && {},
          );
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              // Stop and cleanup can take time. Check again just before the files go.
              if (input.removeWorktree) yield* requireNoWorktreeOwners(dependencies, ref, session);
              if (
                input.removeWorktree &&
                target.kind === "local_worktree" &&
                session.executionTarget.kind === "local_worktree" &&
                target.branchName !== session.executionTarget.branchName
              ) {
                yield* store.setExecutionTarget({ ...ref, executionTarget: target });
              }
              const executionTarget =
                removalConfig && target.kind === "local_worktree"
                  ? yield* removeWorkspaceSessionWorktree(
                      dependencies,
                      removalConfig,
                      target,
                      worktreePath,
                      provedHeadOid,
                    )
                  : target;
              const archivedAt = yield* Clock.currentTimeMillis;
              const archived = yield* backgroundStep(
                { id: "chat-archive", label: "Move to archived sessions" },
                store.archive({ ...ref, executionTarget, archivedAt }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new HostOperationError({
                        operation: "workspaceSession.archive.persist",
                        message: "Could not save the archived session. Archive it again to finish.",
                        cause,
                      }),
                  ),
                ),
              );
              return { kind: "archived" as const, session: archived };
            }),
          );
        });
        return yield* children.reduceRight(
          (operation, child) => operationGate.run(child, operation),
          archive,
        );
      }),
    );

  const archive = (input: WorkspaceSessionArchiveInput) =>
    operationGate.run(
      input,
      archiveInGate(input).pipe(
        Effect.flatMap((result) =>
          result.kind === "archived"
            ? Effect.succeed(result.session)
            : Effect.fail(
                new HostValidationError({
                  message: result.hasSideChats
                    ? "This session or one of its side chats is running. Confirm Stop to archive them together."
                    : "This session is running. Confirm Stop to archive it.",
                  field: "confirmStop",
                }),
              ),
        ),
      ),
    );

  /** Tells if a session that no user archives works, or has queued messages. */
  const isBusy = (ref: WorkspaceSessionStoreRef, session: WorkspaceSession) =>
    Effect.gen(function* () {
      const family = yield* readFamily(ref);
      const agents = yield* readWorkspaceSessionAgents(dependencies, family, session);
      // An archive deletes the queued messages, and no user confirms this one.
      return agents.running || agents.refs.some(dependencies.hasQueuedMessages);
    });

  /**
   * Archives a session that no user confirms. The caller holds its operation gate. `changed` means
   * that the worktree or its branch changed after the plan, so the session stays for a later pass.
   */
  const archiveUnattended = (
    { workspaceId, sessionId }: WorkspaceSessionRefInput,
    plan: Exclude<MergedWorktreePlan, { kind: "wait" }>,
  ) => {
    const input: WorkspaceSessionArchiveInput = {
      workspaceId,
      sessionId,
      confirmStop: false,
      removeWorktree: plan.kind === "remove",
    };
    if (plan.kind === "keep") return archiveInGate(input);
    input.worktreeConfirmation = plan.worktreeConfirmation;
    return archiveInGate(input, plan.provedHeadOid).pipe(
      Effect.catchTag("HostValidationError", (error) =>
        isWorktreeChanged(error)
          ? Effect.succeed({ kind: "changed" as const })
          : Effect.fail(error),
      ),
    );
  };

  /**
   * Applies an archive merge action. It never stops an agent: a session with work or queued
   * messages, or with uncommitted changes before a worktree removal, waits for a later pass. When
   * the choice changed after the pass read it, the session stays, and the next pass applies the new
   * choice.
   */
  const archiveOnMergedPullRequest = (input: MergedPullRequestArchiveInput) =>
    operationGate.run(
      input,
      Effect.gen(function* () {
        const { ref, session } = yield* recordFor(input);
        const action =
          session.pullRequestMergeAction ??
          (yield* dependencies.settingsConfig.readGlobalConfig()).git.sessionPullRequestMergeAction;
        if (session.archivedAt !== null || action !== input.action)
          return { outcome: "skipped" } as const;
        // A busy session waits for many passes, so this check runs before the worktree checks.
        if (yield* isBusy(ref, session)) return { outcome: "waiting", reason: "busy" } as const;
        const plan =
          action === "archive_and_remove_worktree"
            ? yield* planMergedWorktreeRemoval(dependencies, ref, session, input.mergedHeadOid)
            : ({ kind: "keep" } as const);
        if (plan.kind === "wait")
          return { outcome: "waiting", reason: "uncommitted_changes" } as const;
        const result = yield* archiveUnattended(input, plan);
        if (result.kind === "busy") return { outcome: "waiting", reason: "busy" } as const;
        if (result.kind === "changed")
          return { outcome: "waiting", reason: "worktree_changed" } as const;
        return { outcome: "archived", session: result.session } as const;
      }),
    );

  return { archive, archiveOnMergedPullRequest };
};

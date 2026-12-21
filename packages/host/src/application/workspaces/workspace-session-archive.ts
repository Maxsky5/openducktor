import {
  type WorkspaceSessionArchiveInput,
  type WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import {
  backgroundStep,
  planBackgroundSteps,
} from "../operation-progress/background-operation-progress";
import { closeOwnerBrowserTabs } from "../browser/browser-owner-cleanup";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import { releaseWorkspaceSessionAgents } from "./workspace-session-archive-agents";
import { createWorkspaceSessionRecordReader } from "./workspace-session-record-reader";
import type { WorkspaceSessionServiceDependencies } from "./workspace-session-service";
import { acquireWorkspaceSessionTerminalCleanup } from "./workspace-session-terminal-cleanup";
import {
  readWorkspaceSessionArchivePreview,
  removeWorkspaceSessionWorktree,
} from "./workspace-session-worktree-lifecycle";
import { hasWorktreeOwners, requireNoWorktreeOwners } from "./workspace-session-worktree-owners";

/** The manual archive of a Workspace Session and the archive after its pull request merged. */
export const createWorkspaceSessionArchive = (
  dependencies: WorkspaceSessionServiceDependencies,
) => {
  const { store, settings, operationGate } = dependencies;
  const { recordFor } = createWorkspaceSessionRecordReader(dependencies);

  /** Archives a session. The caller holds its operation gate. */
  const archiveInGate = (input: WorkspaceSessionArchiveInput) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { ref, session } = yield* recordFor(input);
        if (session.archivedAt !== null) return { kind: "archived" as const, session };
        const childIds = yield* store.listSideChatIds(ref);
        const family = [ref, ...childIds.map((sessionId) => ({ ...ref, sessionId }))];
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
          }
          if (input.removeWorktree) {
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
          } else if (session.externalSessionId !== null) {
            if (
              target.kind !== "local_worktree" ||
              (yield* dependencies.filesystem.exists(target.workingDirectory))
            )
              yield* dependencies.checkoutReads.validateSessionTarget(ref.repoPath, target);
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
        return yield* childIds.reduceRight(
          (operation, sessionId) => operationGate.run({ ...ref, sessionId }, operation),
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

  /**
   * Applies an archive merge action. It never stops an agent: a session with work, or with
   * uncommitted changes before a worktree removal, waits for a later pass.
   */
  const archiveOnMergedPullRequest = (
    input: WorkspaceSessionRefInput & { removeWorktree: boolean },
  ) =>
    operationGate.run(
      input,
      Effect.gen(function* () {
        const { ref, session } = yield* recordFor(input);
        if (session.archivedAt !== null) return { outcome: "skipped" } as const;
        let removal: Pick<WorkspaceSessionArchiveInput, "removeWorktree" | "worktreeConfirmation"> =
          { removeWorktree: false };
        const target = session.executionTarget;
        if (input.removeWorktree && target.kind === "local_worktree") {
          const config = yield* requireShared(
            yield* settings.readRepoSettings(input.workspaceId),
            DEFAULT_TARGET_SETTINGS,
          );
          const preview = yield* readWorkspaceSessionArchivePreview(
            dependencies,
            { ...config, repoPath: ref.repoPath },
            target,
          );
          if (preview.worktreeExists && preview.hasUncommittedChanges)
            return { outcome: "waiting", reason: "uncommitted_changes" } as const;
          // Another owner keeps the worktree and branch, and the archive still happens.
          if (
            preview.worktreeExists &&
            preview.branchName &&
            !(yield* hasWorktreeOwners(dependencies, ref, session))
          )
            removal = {
              removeWorktree: true,
              worktreeConfirmation: {
                workingDirectory: target.workingDirectory,
                branchName: preview.branchName,
              },
            };
        }
        const result = yield* archiveInGate({ ...input, confirmStop: false, ...removal });
        if (result.kind === "busy") return { outcome: "waiting", reason: "busy" } as const;
        return { outcome: "archived", session: result.session } as const;
      }),
    );

  return { archive, archiveOnMergedPullRequest };
};

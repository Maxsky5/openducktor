import { requireShared } from "./shared-repo-settings-reads";
import { WORKSPACE_SESSION_WORKTREE_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import {
  type WorkspaceSession,
  type WorkspaceSessionRefInput,
  effectiveWorkspaceSessionTargetBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type {
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
} from "../../ports/workspace-session-store-port";
import {
  openWorkspacePullRequestPass,
  type WorkspacePullRequestPassDependencies,
} from "../pull-requests/workspace-pull-request-pass";
import { pullRequestRecordsMatch } from "../tasks/support/pull-request-records-match";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import {
  createWorkspaceSessionRecordReader,
  type WorkspaceSessionRecordReaderDependencies,
} from "./workspace-session-record-reader";
import { type WorkspaceSessionTargetDependencies } from "./workspace-session-target";
import { withRestoredWorkspaceSessionWorktree } from "./workspace-session-worktree-lifecycle";

export type WorkspaceSessionRestoreDependencies = WorkspaceSessionTargetDependencies &
  WorkspaceSessionRecordReaderDependencies & {
    settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig" | "readRepoSettings">;
    store: Pick<WorkspaceSessionStorePort, "restore" | "listSideChatIds" | "setPullRequest">;
    /** Reads the current state of an open linked pull request before a restore. */
    gitProviderResolver: WorkspacePullRequestPassDependencies["gitProviderResolver"];
    lifecycle: Pick<TaskSessionLifecycleCoordinator, "acquireWorktreeLifecycle">;
    operationGate: Pick<ReturnType<typeof createWorkspaceSessionOperationGate>, "run">;
  };

export const createWorkspaceSessionRestore = (
  dependencies: WorkspaceSessionRestoreDependencies,
) => {
  const { store, settings, operationGate } = dependencies;
  const { recordFor } = createWorkspaceSessionRecordReader(dependencies);
  /**
   * True when the linked pull request merged before the restore. An open link reads its current
   * state first, so a merge during the archive counts.
   */
  const mergedBeforeRestore = (ref: WorkspaceSessionStoreRef, session: WorkspaceSession) =>
    Effect.gen(function* () {
      let linked = session.pullRequest;
      if (!linked) return false;
      if (linked.state === "open" || linked.state === "draft") {
        const opening = yield* openWorkspacePullRequestPass(
          {
            gitProviderResolver: dependencies.gitProviderResolver,
            workspaceSettingsService: settings,
          },
          ref.workspaceId,
        );
        // A link of another provider is not read, as in the pull request sync.
        if (opening.ran && linked.providerId === opening.pass.providerId) {
          const read = yield* opening.pass.pullRequests.refresh({
            repoConfig: opening.pass.repoConfig,
            linkedPullRequest: linked,
          });
          if (read.record.url === linked.url) {
            if (!pullRequestRecordsMatch(read.record, linked))
              yield* store.setPullRequest({ ...ref, pullRequest: read.record });
            linked = read.record;
          }
        }
      }
      return linked.state === "merged";
    }).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "workspaceSession.restore.pullRequest",
            message: `Could not read the pull request of this session: ${errorMessage(cause)} Check Git provider access, then restore the session again.`,
            cause,
          }),
      ),
    );
  return (input: WorkspaceSessionRefInput) =>
    operationGate.run(
      input,
      Effect.scoped(
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          if (session.archivedAt === null) return session;
          yield* store.listSideChatIds(ref);
          // A restored session never archives for a pull request that merged before the restore.
          const keep = (yield* mergedBeforeRestore(ref, session))
            ? ({ pullRequestMergeAction: "keep" } as const)
            : {};
          const target = session.executionTarget;
          const canonicalPath = yield* dependencies.worktreeFiles.resolveWorktreeRemovalPath(
            target.workingDirectory,
          );
          yield* dependencies.lifecycle.acquireWorktreeLifecycle([canonicalPath]);
          // A sibling can remove or recreate the checkout without updating this record.
          if (
            target.kind === "local_worktree" &&
            (target.worktreeState === "removed" || target.branchName !== null) &&
            !(yield* dependencies.filesystem.exists(target.workingDirectory))
          ) {
            const config = yield* requireShared(
              yield* settings.readRepoSettings(input.workspaceId),
              WORKSPACE_SESSION_WORKTREE_SETTINGS,
            );
            const targetBranch = effectiveWorkspaceSessionTargetBranch(
              target.kind,
              session.targetBranch,
              config.defaultTargetBranch,
            );
            if (!targetBranch) {
              return yield* new HostValidationError({
                field: "targetBranch",
                message:
                  "The repository default target branch is Tracked upstream, which cannot recreate a branch. Choose a target branch for this session, then restore it.",
              });
            }
            return yield* withRestoredWorkspaceSessionWorktree(
              dependencies,
              input,
              { ...config, repoPath: ref.repoPath },
              target,
              targetBranch,
              (executionTarget) => store.restore({ ...ref, ...keep, executionTarget }),
            );
          }
          yield* dependencies.checkoutReads.validateSessionTarget(ref.repoPath, target);
          if (target.kind === "local_worktree" && target.worktreeState === "removed") {
            return yield* store.restore({
              ...ref,
              ...keep,
              executionTarget: { ...target, worktreeState: "present" },
            });
          }
          return yield* store.restore({ ...ref, ...keep });
        }),
      ),
    );
};

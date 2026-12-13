import { requireShared } from "./shared-repo-settings-reads";
import { WORKSPACE_SESSION_WORKTREE_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import {
  type WorkspaceSessionRefInput,
  effectiveWorkspaceSessionTargetBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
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
    store: Pick<WorkspaceSessionStorePort, "restore" | "listSideChatIds">;
    lifecycle: Pick<TaskSessionLifecycleCoordinator, "acquireWorktreeLifecycle">;
    operationGate: Pick<ReturnType<typeof createWorkspaceSessionOperationGate>, "run">;
  };

export const createWorkspaceSessionRestore = (
  dependencies: WorkspaceSessionRestoreDependencies,
) => {
  const { store, settings, operationGate } = dependencies;
  const { recordFor } = createWorkspaceSessionRecordReader(dependencies);
  return (input: WorkspaceSessionRefInput) =>
    operationGate.run(
      input,
      Effect.scoped(
        Effect.gen(function* () {
          const { ref, session } = yield* recordFor(input);
          if (session.archivedAt === null) return session;
          yield* store.listSideChatIds(ref);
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
              (executionTarget) => store.restore({ ...ref, executionTarget }),
            );
          }
          yield* dependencies.checkoutReads.validateSessionTarget(ref.repoPath, target);
          if (target.kind === "local_worktree" && target.worktreeState === "removed") {
            return yield* store.restore({
              ...ref,
              executionTarget: { ...target, worktreeState: "present" },
            });
          }
          return yield* store.restore(ref);
        }),
      ),
    );
};

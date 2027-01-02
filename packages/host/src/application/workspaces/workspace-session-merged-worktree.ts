import {
  type WorkspaceSession,
  type WorkspaceSessionArchiveInput,
  workspaceSessionWorktreeBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStoreRef } from "../../ports/workspace-session-store-port";
import { mergedPullRequestHasBranch } from "../pull-requests/merged-pull-request-branch";
import { requireRepoPath } from "./workspace-session-record-reader";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSessionTargetDependencies } from "./workspace-session-target";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import { readWorkspaceSessionArchivePreview } from "./workspace-session-worktree-lifecycle";
import {
  hasWorktreeOwners,
  type WorktreeOwnerDependencies,
} from "./workspace-session-worktree-owners";

export type MergedWorktreePlanDependencies = WorkspaceSessionTargetDependencies &
  WorktreeOwnerDependencies & {
    settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  };

type MergedWorktreePlan =
  | { kind: "wait" }
  | { kind: "keep" }
  | {
      kind: "remove";
      worktreeConfirmation: NonNullable<WorkspaceSessionArchiveInput["worktreeConfirmation"]>;
    };

/**
 * Decides if the archive after a merge can remove the worktree and its local branch. No user
 * confirms this removal, so it runs only when it loses no commit: the worktree is on the branch of
 * the session, and the merged pull request has every commit of that branch. Otherwise the archive
 * keeps both. Uncommitted changes on the branch wait for the user. A folder that an earlier removal
 * left goes only when it has no files.
 */
export const planMergedWorktreeRemoval = (
  dependencies: MergedWorktreePlanDependencies,
  scope: WorkspaceSessionStoreRef & { repoPath: string | null },
  session: WorkspaceSession,
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null,
): Effect.Effect<MergedWorktreePlan, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const target = session.executionTarget;
    const branchName = workspaceSessionWorktreeBranch(session);
    if (target.kind !== "local_worktree" || branchName === null) return { kind: "keep" };
    const ref = yield* requireRepoPath(scope);
    if (!(yield* dependencies.filesystem.exists(target.workingDirectory))) return { kind: "keep" };
    const leftover = yield* dependencies.sessionWorktrees.readLeftover({
      workspaceId: ref.workspaceId,
      repoPath: ref.repoPath,
      workingDirectory: target.workingDirectory,
    });
    if (leftover === null) {
      const current = yield* dependencies.git.getCurrentBranch(target.workingDirectory);
      if (current.detached || current.name !== branchName) return { kind: "keep" };
    } else if (!leftover.isManaged || leftover.fileCount > 0) {
      return { kind: "keep" };
    }
    const config = yield* requireShared(
      yield* dependencies.settings.readRepoSettings(ref.workspaceId),
      DEFAULT_TARGET_SETTINGS,
    );
    const preview = yield* readWorkspaceSessionArchivePreview(
      dependencies,
      { ...config, repoPath: ref.repoPath },
      target,
    );
    if (preview.hasUncommittedChanges) return { kind: "wait" };
    const safe = yield* mergedPullRequestHasBranch(
      dependencies.git,
      ref.repoPath,
      branchName,
      mergedHeadOid,
    );
    if (!safe || (yield* hasWorktreeOwners(dependencies, ref, session))) return { kind: "keep" };
    return {
      kind: "remove",
      worktreeConfirmation: { workingDirectory: target.workingDirectory, branchName },
    };
  });

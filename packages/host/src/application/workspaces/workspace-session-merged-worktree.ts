import { type WorkspaceSession, workspaceSessionWorktreeBranch } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStoreRef } from "../../ports/workspace-session-store-port";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSessionServiceDependencies } from "./workspace-session-service";
import { readWorkspaceSessionArchivePreview } from "./workspace-session-worktree-lifecycle";
import { hasWorktreeOwners } from "./workspace-session-worktree-owners";

/**
 * Decides if the archive after a merge can remove the worktree and its local branch. No user
 * confirms this removal, so it runs only when it loses no commit: the worktree is on the branch of
 * the session, and the merged pull request has every commit of that branch. Otherwise the archive
 * keeps both. Uncommitted changes on the branch wait for the user.
 */
export const planMergedWorktreeRemoval = (
  dependencies: WorkspaceSessionServiceDependencies,
  ref: WorkspaceSessionStoreRef & { repoPath: string },
  session: WorkspaceSession,
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null,
): Effect.Effect<"remove" | "keep" | "wait", HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const target = session.executionTarget;
    const branchName = workspaceSessionWorktreeBranch(session);
    if (target.kind !== "local_worktree" || branchName === null) return "keep";
    if (!(yield* dependencies.filesystem.exists(target.workingDirectory))) return "keep";
    const current = yield* dependencies.git.getCurrentBranch(target.workingDirectory);
    if (current.detached || current.name !== branchName) return "keep";
    const config = yield* requireShared(
      yield* dependencies.settings.readRepoSettings(ref.workspaceId),
      DEFAULT_TARGET_SETTINGS,
    );
    const preview = yield* readWorkspaceSessionArchivePreview(
      dependencies,
      { ...config, repoPath: ref.repoPath },
      target,
    );
    if (preview.hasUncommittedChanges) return "wait";
    if (mergedHeadOid === null) return "keep";
    const included = yield* dependencies.sessionWorktrees.isBranchIncluded({
      repoPath: ref.repoPath,
      branchName,
      commitOid: mergedHeadOid,
    });
    return included && !(yield* hasWorktreeOwners(dependencies, ref, session)) ? "remove" : "keep";
  });

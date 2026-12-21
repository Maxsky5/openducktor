import type { WorkspaceSession, WorkspaceSessionArchiveInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceSessionStoreRef } from "../../ports/workspace-session-store-port";
import { requireShared } from "./shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "./shared-setting-needs";
import type { WorkspaceSessionServiceDependencies } from "./workspace-session-service";
import { readWorkspaceSessionArchivePreview } from "./workspace-session-worktree-lifecycle";
import { hasWorktreeOwners } from "./workspace-session-worktree-owners";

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
 * keeps both. Uncommitted changes on the branch wait for the user.
 */
export const planMergedWorktreeRemoval = (
  dependencies: WorkspaceSessionServiceDependencies,
  ref: WorkspaceSessionStoreRef & { repoPath: string },
  session: WorkspaceSession,
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null,
) =>
  Effect.gen(function* () {
    const keep: MergedWorktreePlan = { kind: "keep" };
    const target = session.executionTarget;
    if (target.kind !== "local_worktree" || target.branchName === null) return keep;
    const { branchName, workingDirectory } = target;
    if (!(yield* dependencies.filesystem.exists(workingDirectory))) return keep;
    const current = yield* dependencies.git.getCurrentBranch(workingDirectory);
    if (current.detached || current.name !== branchName) return keep;
    const config = yield* requireShared(
      yield* dependencies.settings.readRepoSettings(ref.workspaceId),
      DEFAULT_TARGET_SETTINGS,
    );
    const preview = yield* readWorkspaceSessionArchivePreview(
      dependencies,
      { ...config, repoPath: ref.repoPath },
      target,
    );
    if (preview.hasUncommittedChanges) return { kind: "wait" } satisfies MergedWorktreePlan;
    if (mergedHeadOid === null) return keep;
    const included = yield* dependencies.sessionWorktrees.isBranchIncluded({
      repoPath: ref.repoPath,
      branchName,
      commitOid: mergedHeadOid,
    });
    if (!included || (yield* hasWorktreeOwners(dependencies, ref, session))) return keep;
    return {
      kind: "remove",
      worktreeConfirmation: { workingDirectory, branchName },
    } satisfies MergedWorktreePlan;
  });

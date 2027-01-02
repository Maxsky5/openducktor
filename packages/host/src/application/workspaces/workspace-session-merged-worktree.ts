import {
  type GitTargetBranch,
  type WorkspaceSession,
  type WorkspaceSessionArchiveInput,
  workspaceSessionWorktreeBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { targetBranchRef } from "../../domain/task/task-branch-policy";
import type { HostError } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStoreRef } from "../../ports/workspace-session-store-port";
import { mergedPullRequestHasBranch } from "../pull-requests/merged-pull-request-branch";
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
    git: Pick<GitPort, "listRefTips">;
    settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  };

export type MergedWorktreePlan =
  | { kind: "wait" }
  | { kind: "keep" }
  | {
      kind: "remove";
      worktreeConfirmation: NonNullable<WorkspaceSessionArchiveInput["worktreeConfirmation"]>;
      /** The last commit of the branch at the check. The removal refuses another one. */
      provedHeadOid: string;
    };

/**
 * Decides if an archive that no user confirms can remove the worktree and its local branch. It
 * removes them only when it loses no commit: the worktree is on the branch of the session, and
 * `hasEveryCommit` finds each commit of that branch somewhere else. Otherwise the archive keeps
 * both. Uncommitted changes on the branch give `wait`. A folder that an earlier removal left goes
 * only when it has no files. An older runner cannot check again at the removal, so it keeps both.
 */
const planUnattendedWorktreeRemoval = (
  dependencies: MergedWorktreePlanDependencies,
  ref: WorkspaceSessionStoreRef & { repoPath: string },
  session: WorkspaceSession,
  hasEveryCommit: (
    branchName: string,
    defaultTargetBranch: GitTargetBranch,
  ) => Effect.Effect<boolean, HostError>,
): Effect.Effect<MergedWorktreePlan, HostError | TaskStoreError> =>
  Effect.gen(function* () {
    const target = session.executionTarget;
    const branchName = workspaceSessionWorktreeBranch(session);
    if (target.kind !== "local_worktree" || branchName === null) return { kind: "keep" };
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
    if (!(yield* dependencies.sessionWorktrees.checksProvedHead())) return { kind: "keep" };
    // Read before the proof, so a commit during the proof stops the removal.
    const [head] = yield* dependencies.git.listRefTips(ref.repoPath, [`refs/heads/${branchName}`]);
    if (!head) return { kind: "keep" };
    const safe = yield* hasEveryCommit(branchName, config.defaultTargetBranch);
    if (!safe || (yield* hasWorktreeOwners(dependencies, ref, session))) return { kind: "keep" };
    return {
      kind: "remove",
      worktreeConfirmation: { workingDirectory: target.workingDirectory, branchName },
      provedHeadOid: head.oid,
    };
  });

/** The removal after a merge: the merged pull request must have every commit of the branch. */
export const planMergedWorktreeRemoval = (
  dependencies: MergedWorktreePlanDependencies,
  ref: WorkspaceSessionStoreRef & { repoPath: string },
  session: WorkspaceSession,
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null,
) =>
  planUnattendedWorktreeRemoval(dependencies, ref, session, (branchName) =>
    mergedPullRequestHasBranch(dependencies.git, ref.repoPath, branchName, mergedHeadOid),
  );

/**
 * The removal in the cleanup of a Routine. The branch on a remote, the target branch, or the merged
 * pull request must have every commit of the branch.
 */
export const planFinishedWorktreeRemoval = (
  dependencies: MergedWorktreePlanDependencies,
  ref: WorkspaceSessionStoreRef & { repoPath: string },
  session: WorkspaceSession,
  /** Reads the last commit of the merged pull request of the session, or null. */
  readMergedHead: Effect.Effect<string | null, HostError>,
) =>
  planUnattendedWorktreeRemoval(dependencies, ref, session, (branchName, defaultTargetBranch) =>
    Effect.gen(function* () {
      const { git } = dependencies;
      const tips = yield* git.listRefTips(ref.repoPath, [
        `refs/remotes/*/${branchName}`,
        targetBranchRef(session.targetBranch ?? defaultTargetBranch),
      ]);
      for (const oid of new Set(tips.map((tip) => tip.oid)))
        if (yield* git.isBranchIncluded(ref.repoPath, branchName, oid)) return true;
      return yield* mergedPullRequestHasBranch(
        git,
        ref.repoPath,
        branchName,
        yield* readMergedHead,
      );
    }),
  );

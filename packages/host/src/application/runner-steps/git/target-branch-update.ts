import {
  type BranchUpdateOutcome,
  type GitTargetBranch,
  UPSTREAM_TARGET_BRANCH,
} from "@openducktor/contracts";
import { type Duration, Effect } from "effect";
import { branchRef, LOCAL_BRANCH_REF_PREFIX } from "../../../domain/git/branch-refs";
import { checkoutBranch, targetBranchRef } from "../../../domain/task/task-branch-policy";
import { errorMessage, HostOperationError } from "../../../effect/host-errors";
import { createSerialGate } from "../../../effect/serial-gate";
import type { GitPortError, MachineGitPort } from "../../../ports/git-port";
import type { TryGuard } from "../../../ports/operation-guard-port";
import type { TargetBranchUpdatePort } from "../../../ports/target-branch-update-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";

/** A hook that never ends must not keep OpenDucktor open. */
const SHUTDOWN_TIMEOUT: Duration.Input = "30 seconds";

/**
 * Keeps the default target branch of a checkout current. Git work that changes files is one
 * fast-forward, and no cancel stops it.
 */
export type TargetBranchUpdates = TargetBranchUpdatePort & {
  /** Waits for the updates that run. Stop the remote fetches first, so no update can wait on one. */
  shutdown(): Effect.Effect<void, HostOperationError>;
};

type TargetBranchUpdateDependencies = {
  git: Pick<
    MachineGitPort,
    | "canonicalizePath"
    | "compareCommits"
    | "fastForwardUnattended"
    | "findIgnoredPathInUpdate"
    | "getCurrentBranch"
    | "getStatus"
    | "getTrackingBranch"
    | "hasChangedSubmodule"
    | "listRefTips"
    | "readBranchUpstream"
    | "readCheckout"
    | "readOperationInProgress"
  >;
  remoteFetch: Pick<RunnerRemoteFetchService, "fetchTargetRef">;
  tryGuard: TryGuard;
};

/** The local branch that moves, and the remote branch that it follows. */
type BranchSource = {
  branch: string;
  remote: string;
  /** The ref on the remote. The fetch finds it from the tracking ref when it is absent. */
  sourceRef?: string;
  trackingRef: string;
  /** The remote branch as the user reads it, such as `origin/main`. */
  label: string;
};

const notUpdated = (branch: string, message: string): BranchUpdateOutcome => ({
  outcome: "not_updated",
  branch,
  message,
});
const failed = (branch: string, message: string, cause?: Error): BranchUpdateOutcome => ({
  outcome: "failed",
  branch,
  message,
  ...(cause && { details: errorMessage(cause) }),
});

const commitCount = (count: number) => `${count} local ${count === 1 ? "commit" : "commits"}`;

export const createTargetBranchUpdates = ({
  git,
  remoteFetch,
  tryGuard,
}: TargetBranchUpdateDependencies): TargetBranchUpdates => {
  // A reconnect can start an update while the last one still moves the branch.
  const checkouts = createSerialGate();

  /** The branches of an update, or the result when the target follows no remote branch. */
  const resolveSource = (
    repoPath: string,
    targetBranch: GitTargetBranch,
  ): Effect.Effect<BranchSource | BranchUpdateOutcome, GitPortError> =>
    Effect.gen(function* () {
      const target = checkoutBranch(targetBranch);
      const remote = targetBranch.remote?.trim();
      if (remote)
        return {
          branch: target,
          remote,
          trackingRef: targetBranchRef(targetBranch),
          label: `${remote}/${target}`,
        };
      const branch =
        target === UPSTREAM_TARGET_BRANCH ? yield* git.getTrackingBranch(repoPath) : target;
      if (branch === null)
        return notUpdated(
          target,
          "No branch is checked out in the repository folder. Switch to a branch.",
        );
      const upstream = yield* git.readBranchUpstream(repoPath, branch);
      // Git uses `.` for a branch that follows another local branch.
      if (upstream === null || upstream.remote === ".")
        return notUpdated(
          branch,
          `${branch} has no remote branch to get commits from. In the repository settings, choose a remote branch as the default target branch, or turn off automatic updates.`,
        );
      return {
        branch,
        remote: upstream.remote,
        sourceRef: upstream.mergeRef,
        trackingRef: upstream.upstreamRef,
        label: `${upstream.remote}/${upstream.mergeRef.replace(LOCAL_BRANCH_REF_PREFIX, "")}`,
      };
    });

  /** Why the branch must not move, or null. The first reason wins. Every check only reads. */
  const readBlocker = (
    repoPath: string,
    { branch, label }: BranchSource,
    localOid: string | null,
    remoteOid: string,
    ahead: number,
  ) =>
    Effect.gen(function* () {
      const operation = yield* git.readOperationInProgress(repoPath);
      if (operation)
        return `The repository folder has an unfinished ${operation}. Finish or abort it.`;
      const current = yield* git.getCurrentBranch(repoPath);
      if (current.detached)
        return `No branch is checked out in the repository folder. Switch to ${branch}.`;
      if (current.name !== branch)
        return `The repository folder is on the branch ${current.name}. Switch to ${branch} to get the new commits.`;
      if (ahead > 0)
        return `${branch} has ${commitCount(ahead)} that ${ahead === 1 ? "is" : "are"} not on ${label}. Pull and push ${ahead === 1 ? "it" : "them"}, or move ${ahead === 1 ? "it" : "them"} to another branch.`;
      if ((yield* git.getStatus(repoPath)).length > 0)
        // An update does not move submodules, so the last one can have left this change.
        return (yield* git.hasChangedSubmodule(repoPath))
          ? "A submodule has changed. Run `git submodule update` in the repository folder, then commit or discard the changes that remain."
          : "The repository folder has uncommitted changes. Commit or discard them.";
      const ignored = yield* git.findIgnoredPathInUpdate(repoPath, localOid, remoteOid);
      if (ignored !== null)
        return `The update would replace your file ${ignored}, which Git ignores. Move or delete this file.`;
      return null;
    });

  const updateBranch = (repoPath: string, source: BranchSource) =>
    Effect.gen(function* () {
      const { branch, remote, sourceRef, trackingRef, label } = source;
      const fetched = yield* Effect.result(
        remoteFetch.fetchTargetRef({ repoPath, remote, sourceRef, trackingRef }),
      );
      if (fetched._tag === "Failure")
        return failed(
          branch,
          `OpenDucktor could not get the latest commits from ${remote}. Check the network and your access to the remote repository. You can test both with \`git fetch\` in the repository folder.`,
          fetched.failure,
        );
      const localRef = branchRef(branch);
      const tips = yield* git.listRefTips(repoPath, [localRef, trackingRef]);
      const oidOf = (ref: string) => tips.find((tip) => tip.ref === ref)?.oid ?? null;
      // Every later step uses this commit, so a fetch during the checks cannot change the target.
      const remoteOid = fetched.success.outcome === "missing" ? null : oidOf(trackingRef);
      if (remoteOid === null)
        return failed(
          branch,
          `${label} does not exist on the remote anymore. Choose another default target branch in the repository settings.`,
        );
      const compareWithRemote = (oid: string) =>
        oid === remoteOid
          ? Effect.succeed({ ahead: 0, behind: 0 })
          : git.compareCommits(repoPath, oid, remoteOid);
      const localOid = oidOf(localRef);
      const { ahead, behind } =
        localOid === null ? { ahead: 0, behind: null } : yield* compareWithRemote(localOid);
      if (behind === 0) return { outcome: "up_to_date", branch } satisfies BranchUpdateOutcome;
      const blocker = yield* readBlocker(repoPath, source, localOid, remoteOid, ahead);
      if (blocker !== null) return notUpdated(branch, blocker);
      // A stop between two files would leave a partial checkout, so a cancel waits for Git.
      const moved = yield* Effect.result(
        Effect.uninterruptible(git.fastForwardUnattended(repoPath, remoteOid)),
      );
      if (moved._tag === "Failure")
        return failed(
          branch,
          `Git could not add the new commits of ${label} to ${branch}. Read the error details and correct the problem in the repository folder.`,
          moved.failure,
        );
      // The user can switch branches after the checks. Git then moves the other branch. A hook can
      // add a commit, so the branch can be ahead of the fetched commit.
      const movedOid = (yield* git.listRefTips(repoPath, [localRef])).find(
        (tip) => tip.ref === localRef,
      )?.oid;
      const left = movedOid === undefined ? null : yield* compareWithRemote(movedOid);
      if (left?.behind !== 0)
        return failed(
          branch,
          `${branch} did not get the new commits of ${label}. Another branch was probably checked out during the update. Check the current branch of the repository folder and its last commits.`,
        );
      return { outcome: "updated", branch, commitOid: remoteOid } satisfies BranchUpdateOutcome;
    });

  const updateCheckout = (repoPath: string, targetBranch: GitTargetBranch) =>
    Effect.gen(function* () {
      const source = yield* resolveSource(repoPath, targetBranch);
      if ("outcome" in source) return source;
      return yield* Effect.scoped(
        Effect.gen(function* () {
          // Another OpenDucktor process with the same config directory can have this checkout.
          if (!(yield* tryGuard(["target-branch-update", repoPath])))
            return notUpdated(
              source.branch,
              "Another OpenDucktor app is updating this repository folder. Try again in a moment.",
            );
          return yield* updateBranch(repoPath, source);
        }),
      );
    });

  return {
    update: ({ repoPath, targetBranch }) =>
      Effect.gen(function* () {
        const branch = checkoutBranch(targetBranch);
        const opened = yield* Effect.result(
          Effect.gen(function* () {
            const canonicalPath = yield* git.canonicalizePath(repoPath);
            const checkout = yield* git.readCheckout(canonicalPath);
            return { canonicalPath, root: checkout?.root };
          }),
        );
        if (opened._tag === "Failure")
          return failed(
            branch,
            `OpenDucktor cannot open the repository folder ${repoPath}. Restore the folder, or set its new location in the repository settings.`,
            opened.failure,
          );
        const { canonicalPath, root } = opened.success;
        // Git also answers from a parent repository, which the user did not choose.
        if (root !== canonicalPath)
          return failed(
            branch,
            `${repoPath} is not the top folder of a Git repository. Restore the repository, or set its new location in the repository settings.`,
          );
        return yield* checkouts.run(canonicalPath, updateCheckout(canonicalPath, targetBranch));
      }),
    shutdown: () =>
      checkouts.drain().pipe(
        Effect.timeoutOrElse({
          duration: SHUTDOWN_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new HostOperationError({
                operation: "git.updateTargetBranch",
                message:
                  "A branch update did not end in 30 seconds. Git continues. Check the Git hooks of the repository.",
              }),
            ),
        }),
      ),
  };
};

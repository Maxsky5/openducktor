import type { GitPushBranchResult } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { GitPushBranchOptions } from "../../ports/git-port";
import {
  combineOptionalOutput,
  combineOutput,
  type GitCommandRunner,
  requireNonEmptyEffect,
  runGit,
  runGitAllowFailure,
} from "./git-command-runner";
import { getCurrentBranchUnchecked, nonEmptyLines } from "./git-status";
import {
  normalizeMergeRef,
  resolveFallbackRemoteRefForBranch,
  resolveUpstreamRef,
  resolveUpstreamTargetConfigForBranch,
  upstreamTargetBranch,
} from "./git-upstream";

const gitOperationError = (message: string, operation: string): HostOperationError =>
  new HostOperationError({ message, operation });
const gitValidationError = (message: string, field: string): HostValidationError =>
  new HostValidationError({ message, field });
type GitRemoteSyncError = HostOperationErrorAggregate | HostValidationErrorAggregate;
const remoteNameFromTrackingRef = (targetRef: string): string | undefined => {
  const remainder = targetRef.startsWith("refs/remotes/")
    ? targetRef.slice("refs/remotes/".length)
    : undefined;
  const slash = remainder?.indexOf("/") ?? -1;
  return remainder && slash >= 0 ? remainder.slice(0, slash) : undefined;
};
const isNonFastForwardPushRejection = (output: string): boolean =>
  output.includes("rejected") && output.includes("non-fast-forward");
const resolvePushTrackingSyncRefs = (
  runner: GitCommandRunner,
  workingDirectory: string,
  remote: string,
  branch: string,
): Effect.Effect<
  | {
      localBranchRef: string;
      upstreamRef: string;
    }
  | undefined,
  GitRemoteSyncError
> =>
  Effect.gen(function* () {
    if (remote === ".") {
      return undefined;
    }
    let localBranchRef: string | undefined;
    if (branch === "HEAD") {
      const currentBranch = yield* getCurrentBranchUnchecked(runner, workingDirectory);
      if (!currentBranch.name) {
        return undefined;
      }
      localBranchRef = normalizeMergeRef(currentBranch.name);
    } else if (branch.includes(":")) {
      return undefined;
    } else if (branch.startsWith("refs/heads/")) {
      localBranchRef = branch;
    } else if (branch.startsWith("refs/")) {
      return undefined;
    } else {
      localBranchRef = normalizeMergeRef(branch);
    }
    return {
      localBranchRef,
      upstreamRef: resolveUpstreamRef(remote, localBranchRef),
    };
  });
const syncPushedRemoteTrackingRef = (
  runner: GitCommandRunner,
  workingDirectory: string,
  remote: string,
  branch: string,
) =>
  Effect.gen(function* () {
    const refs = yield* resolvePushTrackingSyncRefs(runner, workingDirectory, remote, branch);
    if (!refs) {
      return;
    }
    const localBranchOid = (yield* runGit(runner, workingDirectory, [
      "rev-parse",
      refs.localBranchRef,
    ])).trim();
    if (!localBranchOid) {
      return yield* Effect.fail(
        gitValidationError(
          `git rev-parse returned an empty revision for ${refs.localBranchRef}`,
          "revision",
        ),
      );
    }
    yield* runGit(runner, workingDirectory, ["update-ref", refs.upstreamRef, localBranchOid]);
  });
const listRemoteNames = (runner: GitCommandRunner, workingDirectory: string) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, workingDirectory, ["remote"]);
    if (!result.ok) {
      return yield* Effect.fail(
        gitOperationError(
          `Failed to list git remotes: ${combineOutput(result.stdout, result.stderr)}`,
          "git.remote",
        ),
      );
    }
    return new Set(nonEmptyLines(result.stdout));
  });
/** The upstream remote of the current branch, or the remote that has a branch of this name. */
const resolveCurrentBranchFetchRemote = (
  runner: GitCommandRunner,
  workingDirectory: string,
  currentBranchName: string | undefined,
  availableRemotes: Set<string>,
) =>
  Effect.gen(function* () {
    if (!currentBranchName) return undefined;
    const upstreamTarget = yield* resolveUpstreamTargetConfigForBranch(
      runner,
      workingDirectory,
      currentBranchName,
    );
    if (upstreamTarget && upstreamTarget.remote !== ".") {
      if (!availableRemotes.has(upstreamTarget.remote)) {
        return yield* gitValidationError(
          `Cannot refresh changes because the current branch upstream uses unknown remote \`${upstreamTarget.remote}\``,
          "remote",
        );
      }
      return upstreamTarget.remote;
    }
    const fallbackRemoteRef = yield* resolveFallbackRemoteRefForBranch(
      runner,
      workingDirectory,
      currentBranchName,
    );
    return fallbackRemoteRef ? remoteNameFromTrackingRef(fallbackRemoteRef) : undefined;
  });
const resolveTargetRemoteName = (
  targetBranch: string,
  availableRemotes: Set<string>,
): string | undefined => {
  if (targetBranch === upstreamTargetBranch) {
    return undefined;
  }
  if (targetBranch.startsWith("refs/remotes/")) {
    const remote = remoteNameFromTrackingRef(targetBranch);
    if (remote === undefined || availableRemotes.has(remote)) {
      return remote;
    }
    throw gitValidationError(
      `Cannot refresh changes because compare target \`${targetBranch}\` uses unknown remote \`${remote}\``,
      "targetBranch",
    );
  }
  const slash = targetBranch.indexOf("/");
  if (slash < 0) {
    return undefined;
  }
  const remote = targetBranch.slice(0, slash);
  return availableRemotes.has(remote) ? remote : undefined;
};
/**
 * The remotes that a Git panel fetch updates: the remote of the current branch upstream and the
 * remote of the compare target.
 */
export const resolveFetchRemotes = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch: string,
) =>
  Effect.gen(function* () {
    const target = yield* requireNonEmptyEffect(targetBranch, "target branch");
    const currentBranch = yield* getCurrentBranchUnchecked(runner, workingDirectory);
    const availableRemotes = yield* listRemoteNames(runner, workingDirectory);
    const currentRemote = yield* resolveCurrentBranchFetchRemote(
      runner,
      workingDirectory,
      currentBranch.name,
      availableRemotes,
    );
    if (target === upstreamTargetBranch && !currentRemote && availableRemotes.size > 0) {
      return yield* Effect.fail(
        gitValidationError(
          "Cannot refresh changes because compare target `@{upstream}` requires an upstream remote for the current branch",
          "targetBranch",
        ),
      );
    }
    const targetRemote = yield* Effect.try({
      try: () => resolveTargetRemoteName(target, availableRemotes),
      catch: (cause) =>
        cause instanceof HostValidationError
          ? cause
          : gitOperationError(String(cause), "git.resolve-target-remote"),
    });
    return [...new Set([currentRemote, targetRemote])].filter((remote) => remote !== undefined);
  });
export const pushBranch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  branch: string,
  options: GitPushBranchOptions = {},
): Effect.Effect<GitPushBranchResult, GitRemoteSyncError> =>
  Effect.gen(function* () {
    const remote = yield* requireNonEmptyEffect(options.remote ?? "origin", "remote");
    const targetBranch = yield* requireNonEmptyEffect(branch, "branch");
    const args = ["push", "--porcelain"];
    if (options.setUpstream) {
      args.push("-u");
    }
    if (options.forceWithLease) {
      args.push("--force-with-lease");
    }
    args.push("--", remote, targetBranch);
    const pushResult = yield* runGitAllowFailure(runner, workingDirectory, args);
    const output = combineOptionalOutput(pushResult.stdout, pushResult.stderr);
    if (!pushResult.ok) {
      const detail = output.length > 0 ? output : "No output from git push";
      if (isNonFastForwardPushRejection(detail)) {
        return {
          outcome: "rejected_non_fast_forward",
          remote,
          branch: targetBranch,
          output: detail,
        };
      }
      return yield* Effect.fail(
        gitOperationError(`git push failed for ${remote}/${targetBranch}: ${detail}`, "git.push"),
      );
    }
    let pushedOutput = output;
    const syncResult = yield* syncPushedRemoteTrackingRef(
      runner,
      workingDirectory,
      remote,
      targetBranch,
    ).pipe(Effect.result);
    if (syncResult._tag === "Failure") {
      const error = syncResult.failure;
      const warning = `Push succeeded, but local upstream tracking status may remain stale until the next fetch: ${error instanceof Error ? error.message : String(error)}`;
      pushedOutput = pushedOutput.trim().length > 0 ? `${pushedOutput}\n${warning}` : warning;
    }
    return {
      outcome: "pushed",
      remote,
      branch: targetBranch,
      output: pushedOutput,
    };
  });

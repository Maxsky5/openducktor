import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { GitMergeBranchRequest } from "../../ports/git-port";
import {
  combineOptionalOutput,
  combineOutput,
  type GitCommandRunner,
  referenceExists,
  requireNonEmptyEffect,
  runGit,
  runGitAllowFailure,
  runGitWithStdin,
} from "./git-command-runner";
import {
  getCurrentBranchUnchecked,
  getStatusUnchecked,
  listBranchesUnchecked,
  nonEmptyLines,
} from "./git-status";

const gitOperationError = (message: string, operation: string): HostOperationError =>
  new HostOperationError({ message, operation });
const gitValidationError = (message: string, field: string): HostValidationError =>
  new HostValidationError({ message, field });
export const isBranchIncluded = (
  runner: GitCommandRunner,
  repoPath: string,
  branch: string,
  commitOid: string,
) =>
  Effect.gen(function* () {
    const branchRef = localBranchRef(branch);
    if (!(yield* referenceExists(runner, repoPath, branchRef))) return true;
    // A provider can name a commit that this clone never fetched.
    if (!(yield* referenceExists(runner, repoPath, `${commitOid}^{commit}`))) return false;
    return yield* isAncestor(runner, repoPath, branchRef, commitOid);
  });
export const isAncestor = (
  runner: GitCommandRunner,
  workingDirectory: string,
  ancestor: string,
  descendant: string,
) =>
  Effect.gen(function* () {
    const ancestorRef = yield* requireNonEmptyEffect(ancestor, "ancestor ref");
    const descendantRef = yield* requireNonEmptyEffect(descendant, "descendant ref");
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "merge-base",
      "--is-ancestor",
      "--end-of-options",
      ancestorRef,
      descendantRef,
    ]);
    if (result.ok) {
      return true;
    }
    if (!result.stdout.trim() && !result.stderr.trim()) {
      return false;
    }
    return yield* Effect.fail(
      gitOperationError(
        `git merge-base --is-ancestor ${ancestorRef} ${descendantRef} failed: ${combineOutput(result.stdout, result.stderr)}`,
        "git.merge-base.is-ancestor",
      ),
    );
  });
export const suggestedSquashCommitMessage = (
  runner: GitCommandRunner,
  workingDirectory: string,
  sourceBranch: string,
  targetBranch: string,
) =>
  Effect.gen(function* () {
    const sourceRef = yield* requireNonEmptyEffect(sourceBranch, "source branch");
    const targetRef = yield* requireNonEmptyEffect(targetBranch, "target branch");
    const revListResult = yield* runGitAllowFailure(runner, workingDirectory, [
      "rev-list",
      "--reverse",
      "--end-of-options",
      `${targetRef}..${sourceRef}`,
    ]);
    if (!revListResult.ok) {
      return yield* Effect.fail(
        gitOperationError(
          `git rev-list ${targetRef}..${sourceRef} failed: ${combineOutput(revListResult.stdout, revListResult.stderr)}`,
          "git.rev-list",
        ),
      );
    }
    const [oldestCommit] = nonEmptyLines(revListResult.stdout);
    if (!oldestCommit) {
      return undefined;
    }
    const message = (yield* runGit(runner, workingDirectory, [
      "show",
      "-s",
      "--format=%B",
      oldestCommit,
    ])).trim();
    return message.length > 0 ? message : undefined;
  });
const checkoutBranchFromTargetRef = (targetRef: string): string => {
  const slash = targetRef.indexOf("/");
  return slash >= 0 ? targetRef.slice(slash + 1) : targetRef;
};
/** The full ref of a local branch. As a revision, a short name selects a tag of the same name. */
const localBranchRef = (branch: string): string => `refs/heads/${branch}`;
/** The local branch of a short target name, for a server that does not send the local branch. */
const findLocalTargetBranch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch: string,
) =>
  Effect.map(listBranchesUnchecked(runner, workingDirectory), (branches) =>
    branches.some((branch) => branch.isRemote && branch.name === targetBranch)
      ? checkoutBranchFromTargetRef(targetBranch)
      : targetBranch,
  );
const finishMergeBranchResult = (
  runner: GitCommandRunner,
  workingDirectory: string,
  beforeHead: string,
  output: string,
  onApplied: GitMergeBranchRequest["onApplied"],
) =>
  Effect.gen(function* () {
    const afterHead = yield* runGit(runner, workingDirectory, ["rev-parse", "HEAD"]);
    onApplied?.(afterHead.trim());
    if (beforeHead === afterHead) {
      return {
        outcome: "up_to_date" as const,
        output,
      };
    }
    return {
      outcome: "merged" as const,
      output,
    };
  });
export const mergeConflictOrError = (
  runner: GitCommandRunner,
  workingDirectory: string,
  commandName: string,
  output: string,
) =>
  Effect.gen(function* () {
    const detail = output.length > 0 ? output : `No output from ${commandName}`;
    const conflictedFiles = (yield* getStatusUnchecked(runner, workingDirectory))
      .filter((statusEntry) => statusEntry.status === "unmerged")
      .map((statusEntry) => statusEntry.path);
    if (conflictedFiles.length > 0) {
      return {
        outcome: "conflicts" as const,
        conflictedFiles,
        output: detail,
      };
    }
    return yield* Effect.fail(gitOperationError(`${commandName} failed: ${detail}`, commandName));
  });
const mergeBranchWithCommit = (
  runner: GitCommandRunner,
  workingDirectory: string,
  sourceBranch: string,
  beforeHead: string,
  onApplied: GitMergeBranchRequest["onApplied"],
) =>
  Effect.gen(function* () {
    const sourceRef = localBranchRef(sourceBranch);
    const sourceOid = (yield* runGit(runner, workingDirectory, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${sourceRef}^{commit}`,
    ])).trim();
    // Git titles a merge with its argument. This input gives the title of the short branch name.
    const message = (yield* runGitWithStdin(
      runner,
      workingDirectory,
      ["fmt-merge-msg", "--no-log"],
      `${sourceOid}\t\tbranch '${sourceBranch}' of .\n`,
    )).trim();
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "merge",
      "--no-ff",
      "-m",
      message,
      "--end-of-options",
      sourceRef,
    ]);
    const output = combineOptionalOutput(result.stdout, result.stderr);
    if (!result.ok) {
      return yield* mergeConflictOrError(runner, workingDirectory, "git merge --no-ff", output);
    }
    return yield* finishMergeBranchResult(runner, workingDirectory, beforeHead, output, onApplied);
  });
const mergeBranchWithSquash = (
  runner: GitCommandRunner,
  workingDirectory: string,
  sourceBranch: string,
  beforeHead: string,
  squashCommitMessage: string | undefined,
  onApplied: GitMergeBranchRequest["onApplied"],
) =>
  Effect.gen(function* () {
    const commitMessage = yield* requireNonEmptyEffect(
      squashCommitMessage ?? "",
      "squash commit message",
    );
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "merge",
      "--squash",
      "--end-of-options",
      localBranchRef(sourceBranch),
    ]);
    const output = combineOptionalOutput(result.stdout, result.stderr);
    if (!result.ok) {
      return yield* mergeConflictOrError(runner, workingDirectory, "git merge --squash", output);
    }
    const staged = yield* runGitAllowFailure(runner, workingDirectory, [
      "diff",
      "--cached",
      "--quiet",
    ]);
    if (staged.ok) {
      onApplied?.(beforeHead.trim());
      return {
        outcome: "up_to_date" as const,
        output,
      };
    }
    const commit = yield* runGitAllowFailure(runner, workingDirectory, [
      "commit",
      "-m",
      commitMessage,
    ]);
    const commitOutput = combineOptionalOutput(commit.stdout, commit.stderr);
    if (!commit.ok) {
      return yield* Effect.fail(
        gitOperationError(
          `git commit failed after squash merge: ${commitOutput}`,
          "git.commit.squash-merge",
        ),
      );
    }
    const mergedOutput = combineOptionalOutput(output, commitOutput);
    return yield* finishMergeBranchResult(
      runner,
      workingDirectory,
      beforeHead,
      mergedOutput,
      onApplied,
    );
  });
/** Moves the checked-out branch to `reference`, and returns the Git output. */
export const fastForward = (
  runner: GitCommandRunner,
  workingDirectory: string,
  reference: string,
) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "merge",
      "--ff-only",
      "--end-of-options",
      reference,
    ]);
    const output = combineOptionalOutput(result.stdout, result.stderr);
    if (!result.ok) {
      return yield* gitOperationError(`git merge --ff-only failed: ${output}`, "git.merge.ff-only");
    }
    return output;
  });
const mergeBranchWithRebase = (
  runner: GitCommandRunner,
  workingDirectory: string,
  sourceWorkingDirectory: string | undefined,
  sourceBranch: string,
  targetBranch: string,
  beforeHead: string,
  onApplied: GitMergeBranchRequest["onApplied"],
) =>
  Effect.gen(function* () {
    const rebaseWorkingDirectory = sourceWorkingDirectory ?? workingDirectory;
    const rebase = yield* runGitAllowFailure(runner, rebaseWorkingDirectory, [
      "rebase",
      "--end-of-options",
      localBranchRef(targetBranch),
    ]);
    const rebaseOutput = combineOptionalOutput(rebase.stdout, rebase.stderr);
    if (!rebase.ok) {
      return yield* mergeConflictOrError(
        runner,
        rebaseWorkingDirectory,
        "git rebase",
        rebaseOutput,
      );
    }
    const fastForwardOutput = yield* fastForward(
      runner,
      workingDirectory,
      localBranchRef(sourceBranch),
    );
    const output = combineOptionalOutput(rebaseOutput, fastForwardOutput);
    return yield* finishMergeBranchResult(runner, workingDirectory, beforeHead, output, onApplied);
  });
export const mergeBranch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  request: GitMergeBranchRequest,
) =>
  Effect.gen(function* () {
    const sourceBranch = yield* requireNonEmptyEffect(request.sourceBranch, "source branch");
    const targetBranch = yield* requireNonEmptyEffect(request.targetBranch, "target branch");
    const checkoutTargetBranch =
      request.localTargetBranch ??
      (yield* findLocalTargetBranch(runner, workingDirectory, targetBranch));
    if (sourceBranch === targetBranch) {
      if (request.onApplied) {
        const targetOid = yield* runGit(runner, workingDirectory, [
          "rev-parse",
          "--verify",
          "--end-of-options",
          `${localBranchRef(targetBranch)}^{commit}`,
        ]);
        request.onApplied(targetOid.trim());
      }
      return {
        outcome: "up_to_date" as const,
        output: "Source and target branches are identical",
      };
    }
    if ((yield* getStatusUnchecked(runner, workingDirectory)).length > 0) {
      return yield* Effect.fail(
        gitValidationError("Cannot merge with uncommitted changes", "workingDirectory"),
      );
    }
    yield* switchBranch(runner, workingDirectory, checkoutTargetBranch, false);
    const beforeHead = yield* runGit(runner, workingDirectory, ["rev-parse", "HEAD"]);
    const mergeRunner: GitCommandRunner = (cwd, args, options) =>
      runner(
        cwd,
        args,
        ["merge", "rebase", "commit"].includes(args[0] ?? "") && request.onWorkIssued
          ? { ...options, onStarted: request.onWorkIssued }
          : options,
      );
    if (request.method === "merge_commit") {
      return yield* mergeBranchWithCommit(
        mergeRunner,
        workingDirectory,
        sourceBranch,
        beforeHead,
        request.onApplied,
      );
    }
    if (request.method === "squash") {
      return yield* mergeBranchWithSquash(
        mergeRunner,
        workingDirectory,
        sourceBranch,
        beforeHead,
        request.squashCommitMessage,
        request.onApplied,
      );
    }
    return yield* mergeBranchWithRebase(
      mergeRunner,
      workingDirectory,
      request.sourceWorkingDirectory,
      sourceBranch,
      checkoutTargetBranch,
      beforeHead,
      request.onApplied,
    );
  });
export const switchBranch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  branch: string,
  create: boolean,
) =>
  Effect.gen(function* () {
    const targetBranch = yield* requireNonEmptyEffect(branch, "branch");
    const args = create
      ? ["switch", "-c", targetBranch]
      : ["switch", "--end-of-options", targetBranch];
    yield* runGit(runner, workingDirectory, args);
    return yield* getCurrentBranchUnchecked(runner, workingDirectory);
  });

/** Recovery requires the original immutable result; current branch refs cannot prove it. */
export const isMergeIncluded = (
  runner: GitCommandRunner,
  repoPath: string,
  targetOid: string,
  appliedTargetOid?: string,
) =>
  Effect.gen(function* () {
    if (!/^[a-f0-9]{40,64}$/.test(targetOid))
      return yield* gitValidationError(
        "The recovery target has no valid commit. Refresh approval context.",
        "targetOid",
      );
    if (appliedTargetOid === undefined)
      return yield* gitValidationError(
        "Original applied merge commit evidence is unavailable after host restart. Inspect the original Git result and current target before completing. OpenDucktor cannot safely authorize cleanup or closure from current branch refs. Do not replay the merge or publication.",
        "appliedTargetOid",
      );
    if (!/^[a-f0-9]{40,64}$/.test(appliedTargetOid))
      return yield* gitValidationError(
        "The applied merge has no valid commit evidence. Inspect its original Git result before completing.",
        "appliedTargetOid",
      );
    const targetTree = (yield* runGit(runner, repoPath, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${targetOid}^{tree}`,
    ])).trim();
    const expectedTree = (yield* runGit(runner, repoPath, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${appliedTargetOid}^{tree}`,
    ])).trim();
    return expectedTree === targetTree;
  });

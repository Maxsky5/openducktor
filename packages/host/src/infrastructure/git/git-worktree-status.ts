import type { GitDiffScope, GitCurrentBranch } from "@openducktor/contracts";
import { Effect } from "effect";
import type { GitFileStatus, GitPortError, GitWorktreeStatusData } from "../../ports/git-port";
import { type GitCommandRunner, requireNonEmptyEffect } from "./git-command-runner";
import { buildFileDiffs, loadBranchChangesDiffPayload, loadDiffPayload } from "./git-diff";
import {
  commitsAgainstTargetOrDefault,
  loadRebaseConflictContext,
  resolveEffectiveTargetBranch,
  resolveUpstreamAheadBehind,
  resolveTrackedUpstreamReference,
} from "./git-upstream";
type WorktreeReads = {
  branch: () => Effect.Effect<GitCurrentBranch, GitPortError>;
  status: () => Effect.Effect<GitFileStatus[], GitPortError>;
};

export const buildWorktreeStatusData = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch: string,
  diffScope: GitDiffScope,
  reads: WorktreeReads,
): Effect.Effect<GitWorktreeStatusData, GitPortError> =>
  Effect.gen(function* () {
    const target = yield* requireNonEmptyEffect(targetBranch, "target branch");
    const currentBranch = yield* reads.branch();
    const upstreamTarget = yield* resolveTrackedUpstreamReference(
      runner,
      workingDirectory,
      currentBranch.name,
    );
    const effectiveTargetBranch = resolveEffectiveTargetBranch(target, upstreamTarget);
    const fileStatuses = yield* reads.status();
    let rawDiffPayload;
    if (diffScope !== "target") {
      rawDiffPayload = yield* loadDiffPayload(runner, workingDirectory);
    } else if (effectiveTargetBranch) {
      rawDiffPayload = yield* loadBranchChangesDiffPayload(
        runner,
        workingDirectory,
        effectiveTargetBranch,
      );
    }
    const fileDiffs = rawDiffPayload
      ? yield* buildFileDiffs(
          runner,
          workingDirectory,
          fileStatuses,
          rawDiffPayload.numstat,
          rawDiffPayload.diff,
          { budget: rawDiffPayload.budget },
        )
      : [];
    const targetAheadBehind = yield* commitsAgainstTargetOrDefault(
      runner,
      workingDirectory,
      effectiveTargetBranch,
    );
    const upstreamAheadBehind = yield* resolveUpstreamAheadBehind(
      runner,
      workingDirectory,
      upstreamTarget,
      currentBranch.revision,
    );
    const gitConflict = yield* loadRebaseConflictContext(
      runner,
      workingDirectory,
      currentBranch,
      fileStatuses,
    );
    const status = {
      currentBranch,
      fileStatuses,
      fileDiffs,
      targetAheadBehind,
      upstreamAheadBehind,
    };
    return gitConflict ? { ...status, gitConflict } : status;
  });

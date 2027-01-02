import {
  effectiveWorkspaceSessionTargetBranch,
  UPSTREAM_TARGET_BRANCH,
  type TransferOwner,
  type TransferReview,
  type TransferWorktree,
  transferOwnerOf,
} from "@openducktor/contracts";
import type { TransferNative } from "@openducktor/contracts/runner-link";
import { describeWorktreeOwners } from "@openducktor/core";
import { Effect } from "effect";
import { cleanTaskBranchPrefix } from "../../domain/task/task-branch-policy";
import { requireCheckout } from "../../domain/workspace-checkout";
import { withRunner, type RunnerConnection } from "../../ports/runner-registry-port";
import type { TransferFamily } from "../../ports/transfer-store-port";
import { requireShared } from "../workspaces/shared-repo-settings-reads";
import { readWorktreePathOwners } from "../workspaces/workspace-session-worktree-owners";
import type { TransferDependencies } from "./transfer-dependencies";
import {
  nativeOf,
  type OpenTransferPlace,
  type PlaceCopyInput,
  type PlaceReviewInput,
  profilesOf,
  type TransferPlaceInput,
} from "./transfer-place";
import { problem } from "./transfer-problem";

function worktreeSource(
  owner: TransferOwner,
  checkout: boolean,
  shared: boolean,
): TransferWorktree["source"] {
  if (owner.kind === "task") return "task";
  if (checkout) return "checkout";
  return shared ? "shared" : "worktree";
}

export const settings = (
  services: TransferDependencies,
  connection: RunnerConnection,
  workspaceId: string,
) =>
  withRunner(
    connection,
    Effect.gen(function* () {
      const config = yield* requireShared(yield* services.settings.readRepoSettings(workspaceId), [
        "branchPrefix",
        "actions",
        "worktreeCopyPaths",
        "environment",
        "beforeWorktreeRemoval",
        "defaultTargetBranch",
      ] as const);
      const checkout = yield* requireCheckout(config, connection.authority.runnerId);
      return { ...config, repoPath: checkout.repoPath };
    }),
  );
type TransferSettings = Effect.Success<ReturnType<typeof settings>>;
export const otherWorktreeOwners = (
  services: TransferDependencies,
  connection: RunnerConnection,
  owner: TransferOwner,
  directory: string,
  excludeFamily: boolean,
) => {
  const taskIds = excludeFamily && owner.kind === "task" ? [owner.taskId] : [];
  return withRunner(
    connection,
    readWorktreePathOwners(services.ownerReads, owner, [directory], {
      source:
        excludeFamily && owner.kind === "workspace_session"
          ? { kind: "chat", sessionId: owner.sessionId }
          : { kind: "tasks", taskIds },
      history: "required",
    }),
  ).pipe(Effect.map(({ owners }) => describeWorktreeOwners(owners).length > 0));
};

type WorktreeSettings = { sourceConfig: TransferSettings; targetConfig: TransferSettings };

const protectedBranchOf = (family: TransferFamily, sourceConfig: TransferSettings) =>
  family.comparison?.branch ?? sourceConfig.defaultTargetBranch.branch;

/** The worktree of a task or a chat. Git moves its commits and its changes. */
export const openWorktreePlace: OpenTransferPlace = (services, input) =>
  Effect.gen(function* () {
    const { family, source, target } = input;
    const { workspaceId } = family.owner;
    const targetConfig = yield* settings(services, target, workspaceId);
    const sourceConfig = yield* settings(services, source, workspaceId);
    return {
      sourceInspection: {
        branchPrefix: sourceConfig.branchPrefix,
        protectedBranch: protectedBranchOf(family, sourceConfig),
      },
      catalogDirectory: targetConfig.repoPath,
      settingsKey: JSON.stringify([
        targetConfig.actions,
        targetConfig.worktreeCopyPaths,
        targetConfig.environment,
        sourceConfig.hooks.beforeWorktreeRemoval,
        sourceConfig.environment,
      ]),
      review: (reviewInput) =>
        reviewWorktree(services, { ...input, ...reviewInput, sourceConfig, targetConfig }),
    };
  });

/** Reviews the worktree, and adds it to the review. */
const reviewWorktree = (
  services: TransferDependencies,
  {
    review,
    family,
    source,
    target,
    sourceConfig,
    targetConfig,
    inspection,
    prepared,
  }: TransferPlaceInput & PlaceReviewInput & WorktreeSettings,
) =>
  Effect.gen(function* () {
    const { owner, title } = family;
    const protectedBranch = protectedBranchOf(family, sourceConfig);
    const shared = yield* otherWorktreeOwners(services, source, owner, inspection.directory, true);
    if (owner.kind === "task" && shared)
      review.blockers.push(
        problem(title, "Other work uses the task folder.", "Close that work before moving."),
      );
    const checkout = family.sourceTarget?.kind === "local_repo_root";
    const branch = inspection.branch?.name ?? null;
    const removeSourceWorktree =
      !checkout &&
      !shared &&
      inspection.managed &&
      (owner.kind === "task" || family.origin === "created_for_session") &&
      (!branch || branch !== sourceConfig.defaultTargetBranch.branch);
    let destinationBranch = inspection.attached ? branch : null;
    const needsNewBranch =
      !!destinationBranch && !removeSourceWorktree && owner.kind === "workspace_session";
    const destination = yield* target.link.runner.invoke("transfer.inspect", {
      ...owner,
      side: "target",
      sessions: [],
      profileIds: [],
      branch: inspection.branch,
      prepared: !!prepared,
      ...(needsNewBranch && { branchPrefix: cleanTaskBranchPrefix(targetConfig.branchPrefix) }),
      plannedBranch: prepared || needsNewBranch ? null : branch,
    });
    if (
      destination.branch &&
      inspection.branch &&
      destination.branch.tip !== inspection.branch.tip
    ) {
      yield* source.link.runner.invoke("transfer.inspect", {
        ...owner,
        side: "source",
        branch: destination.branch,
        branchPrefix: sourceConfig.branchPrefix,
        protectedBranch,
        profileIds: [],
        sessions: [],
      });
    }
    if (needsNewBranch) {
      const occupied = new Set([...inspection.branchNames, ...destination.branchNames]);
      const base = cleanTaskBranchPrefix(targetConfig.branchPrefix) + "/move-" + owner.sessionId;
      destinationBranch = base;
      for (let i = 2; occupied.has(destinationBranch); i++) destinationBranch = base + "-" + i;
    }
    if (prepared) destination.directory = prepared;
    const comparison = checkout
      ? effectiveWorkspaceSessionTargetBranch(
          "local_repo_root",
          family.comparison,
          sourceConfig.defaultTargetBranch,
        )
      : family.comparison;
    const worktree: TransferWorktree = {
      source: worktreeSource(owner, checkout, shared),
      sourceDirectory: inspection.directory,
      sourceBranch: branch,
      removeSourceWorktree,
      targetDirectory: destination.directory,
      destinationBranch,
      comparison: comparison?.branch === UPSTREAM_TARGET_BRANCH ? inspection.upstream : comparison,
    };
    review.worktree = worktree;
    if (!removeSourceWorktree)
      review.warnings.push(
        problem(
          "This move includes changes from other work",
          "All changes that Git does not ignore will be copied.",
          "The source folder and branch stay in place.",
        ),
      );
    const sessions = inspection.sessions.map(nativeOf);
    return {
      destination,
      copy: (move: PlaceCopyInput) =>
        copyWorktree(services, move, {
          review,
          family,
          worktree,
          sessions,
          tips: destination.tips,
          targetConfig,
        }),
    };
  });

/** Captures the source worktree, and creates the destination worktree with its setup. */
const copyWorktree = (
  services: TransferDependencies,
  { source, target, moveId }: PlaceCopyInput,
  {
    review,
    family,
    worktree,
    sessions,
    tips,
    targetConfig,
  }: {
    review: TransferReview;
    family: TransferFamily;
    worktree: TransferWorktree;
    sessions: TransferNative[];
    tips: string[];
    targetConfig: TransferSettings;
  },
) =>
  Effect.gen(function* () {
    const owner = transferOwnerOf(family.owner);
    const git = yield* source.link.runner.invoke("transfer.capture", {
      ...owner,
      moveId,
      side: "source",
      tips,
      ...(family.sourceTarget && { sourceTarget: family.sourceTarget }),
      sessions,
      worktree,
    });
    yield* services.relay(owner, moveId, source.link, target.link, { kind: "pack", git });
    yield* services.prepare(target, {
      ...owner,
      moveId,
      side: "target",
      profiles: profilesOf(review),
      worktree,
      repoPath: targetConfig.repoPath,
      copyPaths: targetConfig.worktreeCopyPaths,
      actions: targetConfig.actions,
      environment: targetConfig.environment,
    });
  });

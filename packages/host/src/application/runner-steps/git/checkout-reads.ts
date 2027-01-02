import {
  checkoutBinding,
  type GitComparisonTarget,
  type GitCurrentBranch,
  type GitHistoryPageRequest,
  type GitReadContext,
  type GitTargetBranch,
  isNoProjectWorkspace,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  findInCauseChain,
  HostValidationError,
  isPathNotFoundError,
} from "../../../effect/host-errors";
import type {
  CheckoutCommonDirectories,
  MachineCheckoutReadPort,
} from "../../../ports/checkout-read-port";
import type { GitHistoryPageInput, GitPortError, MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import { validateTaskSessionDirectory } from "../tasks/task-session-directory";
import { resolveRepoPath } from "../../runtimes/runtime-request-resolution";
import { requireRuntimeWorkingDirectoryOf } from "../../runtimes/runtime-working-directory";
import { readWorkspaceCheckout } from "../../git/workspace-checkout";
import { validateWorkspaceSessionTarget } from "../../git/workspace-session-target-check";

// The checkout reads run on the machine of the checkout. The runner answers the `checkoutReads.*`
// operations with them, and the server calls them through `CheckoutReadPort`.

/**
 * Resolves the directory of a Git request. The directory can be inside the repository checkout or
 * inside a registered worktree of the repository.
 */
export const resolveGitWorkingDirectory = (
  gitPort: MachineGitPort,
  repoPath: string,
  workingDir: string | undefined,
  readContext?: GitReadContext,
) =>
  Effect.gen(function* () {
    const canonicalRepoPath = yield* gitPort.canonicalizePath(repoPath).pipe(
      Effect.mapError(
        (error) =>
          new HostValidationError({
            message: `repo_path does not exist or is not accessible: ${repoPath}`,
            field: "repoPath",
            cause: error,
          }),
      ),
    );
    const canonicalWorkingDir =
      !workingDir || workingDir === repoPath
        ? canonicalRepoPath
        : yield* gitPort.canonicalizePath(workingDir).pipe(
            Effect.mapError(
              (error) =>
                new HostValidationError({
                  message: `working_dir does not exist or is not accessible: ${workingDir}`,
                  field: "workingDir",
                  cause: error,
                }),
            ),
          );
    const checkout = yield* readWorkspaceCheckout(
      gitPort,
      { canonicalRepoPath, canonicalDirectory: canonicalWorkingDir },
      readContext,
    );
    switch (checkout.kind) {
      case "repository_checkout":
      case "worktree":
        return canonicalWorkingDir;
      case "repository_missing":
        return yield* notGitRepository(canonicalRepoPath, "repoPath");
      case "not_git_directory":
        return yield* notGitRepository(canonicalWorkingDir, "workingDir");
      case "other_repository":
        return yield* new HostValidationError({
          message: `working_dir is not within authorized repository or linked worktrees: ${workingDir}`,
          field: "workingDir",
        });
      case "unlisted_worktree":
        return yield* new HostValidationError({
          message: `working_dir is in a checkout that Git no longer lists as a worktree of the repository: ${workingDir}. If you moved this worktree, run git worktree repair in it and retry.`,
          field: "workingDir",
        });
    }
  });
const notGitRepository = (directory: string, field: "repoPath" | "workingDir") =>
  Effect.fail(new HostValidationError({ message: `Not a git repository: ${directory}`, field }));

/** The comparison branch of the Git panel in a resolved directory. */
const readComparisonTarget = (
  gitPort: MachineGitPort,
  workingDirectory: string,
  target: GitTargetBranch,
): Effect.Effect<GitComparisonTarget, GitPortError> =>
  Effect.gen(function* () {
    const currentBranch = yield* gitPort.getCurrentBranch(workingDirectory);
    const reference =
      target.branch === "@{upstream}"
        ? yield* gitPort.getTrackedUpstreamReference(workingDirectory)
        : target.remote
          ? `refs/remotes/${target.remote}/${target.branch}`
          : `refs/heads/${target.branch}`;
    // A rebase keeps the upstream of the branch that it rewrites. Another detached HEAD has none.
    if (!reference) {
      return {
        kind: "unavailable",
        reason:
          currentBranch.detached || !currentBranch.name
            ? "Branch comparison is unavailable on a detached HEAD."
            : `Branch ${currentBranch.name} has no tracked upstream. Choose a comparison branch or set an upstream.`,
      };
    }
    if (!(yield* gitPort.referenceExists(workingDirectory, reference))) {
      return {
        kind: "unavailable",
        reason: `Comparison branch ${reference} is unavailable. Fetch its remote or choose an available branch.`,
      };
    }
    return { kind: "available", reference };
  });

const branchChangedError = () =>
  new HostValidationError({
    field: "expectedBranch",
    message: "The branch changed. Refresh to read its History.",
  });

/**
 * A read of the branch that the panel shows. A commit after the panel read the branch keeps the
 * same branch, so the read uses the newest commit. Another branch, or a detached HEAD instead of
 * a branch, fails the read. Writes use `requireCheckout`, which also checks the commit.
 */
const requireBranch = (
  gitPort: Pick<MachineGitPort, "getCurrentBranch">,

  workingDirectory: string,
  expected: GitCurrentBranch,
) =>
  Effect.gen(function* () {
    const actual = yield* gitPort.getCurrentBranch(workingDirectory);
    if (expected.detached !== actual.detached || expected.name !== actual.name) {
      return yield* Effect.fail(branchChangedError());
    }
    return actual;
  });

/** Checks the branch that the History panel shows, then reads one page of its history. */
const readHistoryPage = (
  gitPort: MachineGitPort,
  workingDirectory: string,
  input: Pick<GitHistoryPageRequest, "expectedBranch" | "targetReference" | "page">,
) =>
  Effect.gen(function* () {
    const currentBranch = yield* requireBranch(gitPort, workingDirectory, input.expectedBranch);
    const pageInput: GitHistoryPageInput = {
      currentBranch,
      targetReference: input.targetReference,
    };
    if (input.page) pageInput.page = input.page;
    return yield* gitPort.getHistoryPage(workingDirectory, pageInput);
  });

/**
 * Reads the Git common directory of the canonical checkout `repoPath` and of each peer checkout
 * folder. A peer folder that does not exist, or that is no checkout, has null.
 */
const readCheckoutCommonDirectories = (
  git: Pick<MachineGitPort, "canonicalizePath" | "readCheckout">,
  repoPath: string,
  peers: readonly string[],
): Effect.Effect<CheckoutCommonDirectories, GitPortError> =>
  Effect.gen(function* () {
    const current = yield* git.readCheckout(repoPath);
    const peerDirectories = yield* Effect.forEach(
      peers,
      (peerPath) =>
        Effect.gen(function* () {
          const path = yield* git
            .canonicalizePath(peerPath)
            .pipe(
              Effect.catch((cause) =>
                findInCauseChain(cause, isPathNotFoundError) === null
                  ? Effect.fail(cause)
                  : Effect.succeed(null),
              ),
            );
          if (path === null) return null;
          const checkout = yield* git.readCheckout(path);
          return checkout?.commonDirectory ?? null;
        }),
      { concurrency: 4 },
    );
    return { current: current?.commonDirectory ?? null, peers: peerDirectories };
  });

/** The machine ports of the checkout reads. */
export type CheckoutReadMachinePorts = {
  git: MachineGitPort;
  filesystem: Pick<FilesystemPort, "canonicalize">;
  /** The worktree folders of the runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedRoots">;
  /** The checkout records of the runner. */
  checkouts: Pick<RunnerWorkspaceCheckoutsPort, "read">;
  sessionFolders: Pick<MachineSessionFoldersPort, "requireFolder" | "findInside">;
};

/**
 * The checkout reads over the machine ports of a runner. The runner runs them for its operations,
 * and unit tests run them over their test doubles.
 */
export const createCheckoutReads = ({
  git,
  filesystem,
  worktreeBases,
  checkouts,
  sessionFolders,
}: CheckoutReadMachinePorts): MachineCheckoutReadPort => ({
  resolveGitDirectory: ({ repoPath, workingDir, readContext }) =>
    resolveGitWorkingDirectory(git, repoPath, workingDir, readContext),
  readComparisonTarget: (workingDirectory, target) =>
    readComparisonTarget(git, workingDirectory, target),
  readHistoryPage: (workingDirectory, input) => readHistoryPage(git, workingDirectory, input),
  validateSessionTarget: (repoPath, target, readContext) =>
    validateWorkspaceSessionTarget({ git, sessionFolders }, repoPath, target, readContext),
  validateTaskSessionDirectory: (input) =>
    validateTaskSessionDirectory({ checkouts, filesystem, worktreeBases }, input),
  readCommonDirectories: (repoPath, peers) => readCheckoutCommonDirectories(git, repoPath, peers),
  resolveRepository: (repoPath) => resolveRepoPath(git, repoPath),
  requireRuntimeDirectory: ({ workspaceId, checkout, workingDirectory }) =>
    isNoProjectWorkspace(workspaceId)
      ? sessionFolders.requireFolder(workingDirectory).pipe(Effect.asVoid)
      : requireRuntimeWorkingDirectoryOf(
          { gitPort: git, filesystem, worktreeBases },
          { workspaceId, checkouts: checkout ? [checkoutBinding(checkout)] : [] },
          { workspaceId, workingDirectory },
        ),
});

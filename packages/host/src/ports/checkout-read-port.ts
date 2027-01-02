import type {
  GitComparisonTarget,
  GitCurrentBranch,
  GitHistoryPage,
  GitHistoryPageRequest,
  GitReadContext,
  GitTargetBranch,
  RepoCheckoutConfig,
  WorkspaceSessionExecutionTarget,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { GitPortError } from "./git-port";

/** The Git common directories of a checkout and of its peer folders. */
export type CheckoutCommonDirectories = {
  /** Null when the checkout is not in a Git work tree. */
  current: string | null;
  /** One entry per peer, in order. Null for a missing folder or a folder outside a work tree. */
  peers: (string | null)[];
};

/**
 * The coarse checkout reads of a runner. Each method runs its machine reads in one runner
 * operation and fails with the same errors as the reads that it combines. The runner has all of
 * it. Its Git service and its runtime query reads also use five reads that the server port
 * (`CheckoutReadPort`) does not have.
 */
export type MachineCheckoutReadPort = {
  /**
   * The canonical directory of a Git request: the checkout folder, or a directory of the checkout
   * or of one of its registered worktrees.
   */
  resolveGitDirectory(input: {
    repoPath: string;
    workingDir?: string | undefined;
    readContext?: GitReadContext | undefined;
  }): Effect.Effect<string, GitPortError>;
  /** The comparison branch of the Git panel in a resolved directory. */
  readComparisonTarget(
    workingDirectory: string,
    target: GitTargetBranch,
  ): Effect.Effect<GitComparisonTarget, GitPortError>;
  /** One page of the history of the branch that the panel shows, after a check of that branch. */
  readHistoryPage(
    workingDirectory: string,
    input: {
      expectedBranch: GitCurrentBranch;
      targetReference: string;
      page?: GitHistoryPageRequest["page"];
    },
  ): Effect.Effect<GitHistoryPage, GitPortError>;
  /**
   * The canonical folder of a saved session target that is still its checkout of the workspace.
   * `repoPath` is null only for a session folder.
   */
  validateSessionTarget(
    repoPath: string | null,
    target: WorkspaceSessionExecutionTarget,
    readContext?: GitReadContext,
  ): Effect.Effect<string, GitPortError>;
  /**
   * Checks that the working directory of a task session is inside the checkout of its workspace,
   * or inside one of the managed worktree roots of the workspace.
   */
  validateTaskSessionDirectory(input: {
    workspaceId: string;
    workingDirectory: string;
  }): Effect.Effect<void, HostError>;
  /** The common directory of the canonical checkout `repoPath` and of each peer checkout folder. */
  readCommonDirectories(
    repoPath: string,
    peers: readonly string[],
  ): Effect.Effect<CheckoutCommonDirectories, GitPortError>;
  /** The canonical folder of a Git repository. */
  resolveRepository(repoPath: string): Effect.Effect<string, GitPortError>;
  /** Checks that a runtime working directory belongs to the checkout of a workspace. */
  requireRuntimeDirectory(input: {
    workspaceId: string;
    checkout: RepoCheckoutConfig | null;
    workingDirectory: string;
  }): Effect.Effect<void, GitPortError>;
};

/** The checkout reads that the server calls. Each method is one runner operation. */
export type CheckoutReadPort = Omit<
  MachineCheckoutReadPort,
  | "resolveGitDirectory"
  | "readComparisonTarget"
  | "readHistoryPage"
  | "resolveRepository"
  | "requireRuntimeDirectory"
>;

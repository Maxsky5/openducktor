import type { MachineEdits } from "@openducktor/contracts";
import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type {
  RunnerCheckoutValues,
  SettingsConfigError,
  SharedFilesTrustRecord,
} from "./settings-config-port";

/** The checkout of one workspace on a runner: its folder and the worktree folder override. */
export type WorkspaceCheckoutRecord = {
  readonly workspaceId: string;
  readonly repoPath: string;
  /** The worktree folder override of the runner. Null uses `<config-root>/worktrees/<workspaceId>`. */
  readonly worktreeBasePath: string | null;
};

/**
 * The checkouts of one runner, which its runner store keeps. The server reads and changes them only
 * through the runner protocol, with the methods of `WorkspaceCheckoutsPort`.
 */
export type RunnerWorkspaceCheckoutsPort = {
  /** The runner that keeps these checkouts. */
  readonly runnerId: () => Effect.Effect<string, SettingsConfigError>;
  list(): Effect.Effect<readonly WorkspaceCheckoutRecord[], SettingsConfigError>;
  read(workspaceId: string): Effect.Effect<CheckoutInventory | null, SettingsConfigError>;
  /** The checkouts whose folder is `repoPath`. More than one is a broken registration. */
  findByRepoPath(
    repoPath: string,
  ): Effect.Effect<readonly WorkspaceCheckoutRecord[], SettingsConfigError>;
  /**
   * Creates the checkout of a new workspace in one step. `inserted` tells whether this call created
   * it. A checkout of the workspace with the same folder stays as it is. A checkout of the
   * workspace with another folder stays as it is, and the call fails.
   */
  create(
    checkout: WorkspaceCheckoutRecord,
  ): Effect.Effect<{ readonly inserted: boolean }, SettingsConfigError>;
  /** Removes the checkout and its branch claims. The folder and its worktrees stay on disk. */
  forget(workspaceId: string): Effect.Effect<void, SettingsConfigError>;
  readTrust(workspaceId: string): Effect.Effect<SharedFilesTrustRecord | null, SettingsConfigError>;
  /**
   * Applies `change` to the trust record of the checkout, for its current folder, in one
   * transaction. It fails when the workspace has no checkout.
   */
  updateTrust(
    workspaceId: string,
    change: SharedFilesTrustChange,
    expectedRepoPath?: string,
  ): Effect.Effect<void, SettingsConfigError>;
  /** The worktree that a stopped workspace removal removes next. */
  readPendingRemovalWorktree(
    workspaceId: string,
  ): Effect.Effect<string | null, SettingsConfigError>;
  setPendingRemovalWorktree(
    workspaceId: string,
    worktreePath: string | null,
  ): Effect.Effect<void, SettingsConfigError>;
};

export type CheckoutInventory = WorkspaceCheckoutRecord & RunnerCheckoutValues;

export type ReviewedCheckout = WorkspaceCheckoutRecord & {
  readonly expectedRepoPath?: string | undefined;
  readonly overrides?: MachineEdits | undefined;
};

/** The checkouts that the server calls. Each method is one runner operation. */
export type WorkspaceCheckoutsPort = Omit<RunnerWorkspaceCheckoutsPort, "runnerId" | "list">;

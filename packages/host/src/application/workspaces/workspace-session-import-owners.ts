import {
  checkoutForRunner,
  NO_PROJECT_WORKSPACE_NAME,
  type WorkspaceCatalog,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { CheckoutReadPort } from "../../ports/checkout-read-port";
import type {
  RuntimeOwnershipScope,
  WorkspaceSessionStoreScope,
} from "../../ports/workspace-session-store-port";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

export type RuntimeOwnershipScopeDependencies = {
  settings: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
  checkoutReads: Pick<CheckoutReadPort, "readCommonDirectories">;
};

/** A workspace and its canonical checkout folder, which is null only for No project. */
export type WorkspaceCheckoutScope = WorkspaceSessionStoreScope & {
  runnerId: string;
  repoPath: string | null;
};

/** An ownership scope with the name of each workspace, for messages about a foreign owner. */
type NamedRuntimeOwnershipScope = Omit<RuntimeOwnershipScope, "workspaces"> & {
  workspaces: readonly (WorkspaceSessionStoreScope & { workspaceName: string })[];
};

/**
 * Resolves the registered workspaces, in every lifecycle state, whose repository has the same Git
 * common directory as the workspace. A native conversation in a shared worktree has one owner in
 * this scope. Git runs here, before the store checks the catalog revision in its transaction.
 * An ownership claim takes the result as its `RuntimeOwnershipScope`. The runner reads every
 * common directory in one operation.
 */
export const resolveRuntimeOwnershipScope = (
  { settings, checkoutReads }: RuntimeOwnershipScopeDependencies,
  scope: WorkspaceCheckoutScope,
): Effect.Effect<NamedRuntimeOwnershipScope, HostError> =>
  settings
    .getWorkspaceCatalog()
    .pipe(
      Effect.flatMap((catalog) =>
        resolveRuntimeOwnershipScopeInCatalog(checkoutReads, catalog, scope),
      ),
    );

/** Resolves the ownership scope of the workspace in a workspace catalog that the caller read. */
export const resolveRuntimeOwnershipScopeInCatalog = (
  checkoutReads: RuntimeOwnershipScopeDependencies["checkoutReads"],
  catalog: WorkspaceCatalog,
  scope: WorkspaceCheckoutScope,
): Effect.Effect<NamedRuntimeOwnershipScope, HostError> =>
  Effect.gen(function* () {
    // A session folder belongs to no repository, so no other workspace shares its conversations.
    if (scope.repoPath === null)
      return {
        catalogRevision: catalog.catalogRevision,
        workspaces: [{ workspaceId: scope.workspaceId, workspaceName: NO_PROJECT_WORKSPACE_NAME }],
      };
    const workspaces = [
      ...catalog.openWorkspaces,
      ...catalog.closedWorkspaces,
      ...catalog.incompleteRemovals.map(({ workspace }) => workspace),
    ];
    // A workspace without a checkout, or whose repository no longer exists, has no directory to
    // share.
    const local = workspaces.map((workspace) => ({
      ...workspace,
      checkout: checkoutForRunner(workspace, scope.runnerId),
    }));
    const peers = local.flatMap(({ workspaceId, checkout }) =>
      workspaceId !== scope.workspaceId && checkout ? [checkout.repoPath] : [],
    );
    const directories = yield* checkoutReads.readCommonDirectories(scope.repoPath, peers);
    if (directories.current === null)
      return yield* new HostValidationError({
        field: "repoPath",
        message: `Workspace repository is not a Git work tree: ${scope.repoPath}. Restore the repository before saving session ownership.`,
      });
    let peerIndex = 0;
    const members: (WorkspaceSessionStoreScope & { workspaceName: string })[] = [];
    for (const { workspaceId, checkout, workspaceName } of local) {
      const repoPath = checkout?.repoPath ?? null;
      if (workspaceId === scope.workspaceId) {
        if (repoPath !== scope.repoPath)
          return yield* new HostValidationError({
            field: "repoPath",
            message: "Workspace repository changed. Reload workspaces and retry.",
          });
        members.push({ workspaceId, workspaceName });
        continue;
      }
      if (repoPath === null) continue;
      const commonDirectory = directories.peers[peerIndex];
      peerIndex += 1;
      if (commonDirectory === directories.current) members.push({ workspaceId, workspaceName });
    }
    return { catalogRevision: catalog.catalogRevision, workspaces: members };
  });

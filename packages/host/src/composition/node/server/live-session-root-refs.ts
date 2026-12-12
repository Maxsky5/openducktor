import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { toHostOperationError } from "../../../effect/host-errors";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";

/** Reads the saved session roots of an open workspace on its runner. */
export const createLiveSessionRootRefsReader =
  ({
    store,
    settings,
  }: {
    store: Pick<WorkspaceSessionStorePort, "listLiveSessionRoots">;
    settings: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
  }) =>
  (scope: RunnerWorkspaceRef) =>
    Effect.gen(function* () {
      const catalog = yield* settings.getWorkspaceCatalog();
      const open = catalog.openWorkspaces.some(
        ({ workspaceId, checkout }) =>
          workspaceId === scope.workspaceId && checkout?.runnerId === scope.runnerId,
      );
      if (!open) return [];
      const roots = yield* store.listLiveSessionRoots({
        workspaces: [{ workspaceId: scope.workspaceId }],
      });
      return roots.map((root) => ({ ...root, ...scope }));
    }).pipe(
      Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessions.readOwnedRoots")),
    );

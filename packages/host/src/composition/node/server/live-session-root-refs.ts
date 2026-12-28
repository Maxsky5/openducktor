import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { toHostOperationError } from "../../../effect/host-errors";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import type { ReadOpenSessionWorkspace } from "../../../application/workspaces/workspace-session-runtime-owners";

/** Reads the saved session roots of an open workspace on its runner. */
export const createLiveSessionRootRefsReader =
  ({
    store,
    readOpenWorkspace,
  }: {
    store: Pick<WorkspaceSessionStorePort, "listLiveSessionRoots">;
    readOpenWorkspace: ReadOpenSessionWorkspace;
  }) =>
  (scope: RunnerWorkspaceRef) =>
    Effect.gen(function* () {
      const workspace = yield* readOpenWorkspace(scope);
      if (!workspace) return [];
      const roots = yield* store.listLiveSessionRoots({ workspaces: [workspace] });
      return roots
        .filter((root) => root.runnerId === scope.runnerId)
        .map((root) => ({ ...root, workspaceId: scope.workspaceId }));
    }).pipe(
      Effect.mapError((cause) => toHostOperationError(cause, "workspaceSessions.readOwnedRoots")),
    );

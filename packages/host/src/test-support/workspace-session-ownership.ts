import type { WorkspaceCatalog } from "@openducktor/contracts";
import { workspaceRecordFixture } from "./workspace-record-fixture";
import type {
  RuntimeOwnershipScope,
  WorkspaceSessionStoreScope,
} from "../ports/workspace-session-store-port";

export const workspaceSessionOwnership = (
  scope: WorkspaceSessionStoreScope,
): RuntimeOwnershipScope => ({
  catalogRevision: 0,
  workspaces: [scope],
});

export const workspaceSessionCatalog = (scope: WorkspaceSessionStoreScope): WorkspaceCatalog => ({
  catalogRevision: 0,
  openWorkspaces: [
    workspaceRecordFixture({
      workspaceId: scope.workspaceId,
      workspaceName: scope.workspaceId,
    }),
  ],
  closedWorkspaces: [],
  incompleteRemovals: [],
});

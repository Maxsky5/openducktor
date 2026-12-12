import type { WorkspaceCatalog } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-id";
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
    {
      ...scope,
      workspaceName: scope.workspaceId,
      abbreviation: null,
      tileColor: null,
      isActive: true,
      checkout: {
        runnerId: TEST_RUNNER_ID,
        repoPath: "/repo",
        hasConfig: true,
        configuredWorktreeBasePath: null,
        defaultWorktreeBasePath: null,
        effectiveWorktreeBasePath: null,
      },
    },
  ],
  closedWorkspaces: [],
  incompleteRemovals: [],
});

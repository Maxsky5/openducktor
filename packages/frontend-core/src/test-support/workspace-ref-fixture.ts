import type { WorkspaceRef } from "@openducktor/contracts";

export const workspaceRefFixture = (workspaceId = "workspace-1"): WorkspaceRef => ({
  workspaceId,
});

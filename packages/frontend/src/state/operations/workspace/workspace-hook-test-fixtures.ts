import { checkoutBinding, type WorkspaceRecord } from "@openducktor/contracts";
import { createTestHostConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { HostClient } from "@openducktor/host-client";
import { testWorkspaceRecordCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";

export const workspace = (repoPath: string, isActive = false): WorkspaceRecord => ({
  workspaceId: repoPath.replace(/^\//, "").replaceAll("/", "-") || "repo",
  workspaceName: repoPath.split("/").filter(Boolean).at(-1) ?? "repo",
  abbreviation: null,
  tileColor: null,
  iconDataUrl: null,
  isActive,
  checkouts: [
    checkoutBinding({
      ...testWorkspaceRecordCheckout(repoPath),
      defaultWorktreeBasePath: "/tmp/default-worktrees",
      effectiveWorktreeBasePath: "/tmp/default-worktrees",
    }),
  ],
});

/** A host client that a test changes command by command. Other commands fail. */
export const createWorkspaceHostClient = (): HostClient =>
  Object.assign(createTestHostConnection().client, {
    workspaceList: async () => [],
    workspaceProviderSetupCommit: async () => {
      throw new Error("Not used");
    },
    workspaceSelect: async (workspaceId: string) => workspace(`/${workspaceId}`, true),
    workspaceCatalogGet: async () => ({
      catalogRevision: 0,
      openWorkspaces: [],
      closedWorkspaces: [],
      incompleteRemovals: [],
    }),
    workspaceClose: async (workspaceId: string) => ({
      catalogRevision: 0,
      openWorkspaces: [],
      closedWorkspaces: [workspace(`/${workspaceId}`)],
      incompleteRemovals: [],
    }),
    workspaceReopen: async (workspaceId: string) => ({
      catalogRevision: 0,
      openWorkspaces: [workspace(`/${workspaceId}`, true)],
      closedWorkspaces: [],
      incompleteRemovals: [],
    }),
    workspaceRemove: async () => ({
      catalog: {
        catalogRevision: 0,
        openWorkspaces: [],
        closedWorkspaces: [],
        incompleteRemovals: [],
      },
      removedWorktrees: [],
    }),
    workspaceResolvePath: async () => ({ kind: "new" }),
    workspaceReorder: async (workspaceOrder: string[]) =>
      workspaceOrder.map((workspaceId) => workspace(`/${workspaceId}`)),
    gitGetCurrentBranch: async () => {
      throw new Error("gitGetCurrentBranch not configured");
    },
    gitGetBranches: async () => {
      throw new Error("gitGetBranches not configured");
    },
    gitSwitchBranch: async () => {
      throw new Error("gitSwitchBranch not configured");
    },
  } satisfies Partial<HostClient>);

export const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

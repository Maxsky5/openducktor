import {
  checkoutBinding,
  type WorkspaceCatalog,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { act } from "react";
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

export const workspaceCatalog = (overrides: Partial<WorkspaceCatalog> = {}): WorkspaceCatalog => ({
  catalogRevision: 0,
  openWorkspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
  ...overrides,
});

/** A host client that a test changes command by command. Other commands fail. */
export const createWorkspaceHostClient = (overrides: Partial<HostClient> = {}): HostClient =>
  Object.assign(createTestHostConnection().client, {
    workspaceList: async () => [],
    workspaceSelect: async (workspaceId: string) => workspace(`/${workspaceId}`, true),
    workspaceCatalogGet: async () => workspaceCatalog(),
    workspaceClose: async (workspaceId: string) =>
      workspaceCatalog({ closedWorkspaces: [workspace(`/${workspaceId}`)] }),
    workspaceReopen: async (workspaceId: string) =>
      workspaceCatalog({ openWorkspaces: [workspace(`/${workspaceId}`, true)] }),
    workspaceRemove: async () => ({
      catalog: workspaceCatalog(),
      removedWorktrees: [],
    }),
    workspaceResolvePath: async () => ({ kind: "new" }),
    workspaceReorder: async (workspaceOrder: string[]) =>
      workspaceOrder.map((workspaceId) => workspace(`/${workspaceId}`)),
    ...overrides,
  } satisfies Partial<HostClient>);

export const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

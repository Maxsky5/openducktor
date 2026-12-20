import {
  type WorkspaceCatalog,
  type WorkspacePathResolution,
  type WorkspaceRecord,
  workspaceRecordSchema,
} from "@openducktor/contracts";
import { HostInvariantError } from "../../effect/host-errors";
import type {
  ReportedCatalogRepo,
  ServerCatalogRepo,
  ServerCatalogSnapshot,
  WorkspaceCatalogSnapshot,
} from "../../ports/settings-config-port";

type CatalogConfig<Repo extends ServerCatalogRepo = ReportedCatalogRepo> = Pick<
  WorkspaceCatalogSnapshot,
  "workspaceOrder" | "activeWorkspace"
> & {
  workspaces: Record<string, Repo>;
};

export const workspaceRecordForId = (
  config: CatalogConfig,
  workspaceId: string,
): WorkspaceRecord => {
  const repo = config.workspaces[workspaceId];
  if (!repo) {
    throw new HostInvariantError({
      invariant: "workspace_record_exists",
      message: "Workspace disappeared from config.",
    });
  }
  return workspaceRecordFromRepo(config, workspaceId, repo);
};
/** The workspace IDs in the order of the workspace rail. */
export const sortedWorkspaceIds = (config: CatalogConfig<ServerCatalogRepo>): string[] => {
  const orderedIds: string[] = [];
  const seenIds = new Set<string>();
  for (const workspaceId of config.workspaceOrder) {
    if (config.workspaces[workspaceId] && !seenIds.has(workspaceId)) {
      seenIds.add(workspaceId);
      orderedIds.push(workspaceId);
    }
  }
  const remaining = Object.entries(config.workspaces).sort(
    ([leftId, leftRepo], [rightId, rightRepo]) => {
      const nameComparison = leftRepo.workspaceName.localeCompare(rightRepo.workspaceName);
      return nameComparison === 0 ? leftId.localeCompare(rightId) : nameComparison;
    },
  );
  for (const [workspaceId] of remaining) {
    if (!seenIds.has(workspaceId)) {
      seenIds.add(workspaceId);
      orderedIds.push(workspaceId);
    }
  }
  return orderedIds;
};
const workspaceRecordFromRepo = (
  config: Pick<WorkspaceCatalogSnapshot, "activeWorkspace">,
  workspaceId: string,
  repo: ReportedCatalogRepo,
): WorkspaceRecord => {
  const { checkout } = repo;
  return workspaceRecordSchema.parse({
    workspaceId: repo.workspaceId,
    workspaceName: repo.workspaceName,
    abbreviation: repo.abbreviation ?? null,
    tileColor: repo.tileColor ?? null,
    iconDataUrl: null,
    isActive: config.activeWorkspace === workspaceId,
    checkout: checkout && {
      runnerId: checkout.runnerId,
      repoPath: checkout.repoPath,
      hasConfig: true,
      configuredWorktreeBasePath: checkout.worktreeBasePath ?? null,
      defaultWorktreeBasePath: checkout.defaultWorktreeBasePath,
      effectiveWorktreeBasePath: checkout.effectiveWorktreeBasePath,
    },
  });
};
const workspaceRecordsInEffectiveOrder = (config: CatalogConfig): WorkspaceRecord[] =>
  sortedWorkspaceIds(config).map((workspaceId) => {
    const repo = config.workspaces[workspaceId];
    if (!repo) {
      throw new HostInvariantError({
        invariant: "workspace_order_matches_config",
        message: "Workspace disappeared from config.",
      });
    }
    return workspaceRecordFromRepo(config, workspaceId, repo);
  });
type CatalogState = CatalogConfig<ServerCatalogRepo>;
const isClosedWorkspace = (config: CatalogState, workspaceId: string): boolean =>
  config.workspaces[workspaceId]?.closed === true;
const isIncompleteRemoval = (config: CatalogState, workspaceId: string): boolean =>
  config.workspaces[workspaceId]?.removal !== undefined;
const isBlockedWorkspace = (config: CatalogState, workspaceId: string): boolean =>
  isClosedWorkspace(config, workspaceId) || isIncompleteRemoval(config, workspaceId);
/** The open workspaces in the order of the workspace rail. */
export const openWorkspacesInEffectiveOrder = <Repo extends ServerCatalogRepo>(
  config: CatalogConfig<Repo>,
): Repo[] =>
  sortedWorkspaceIds(config).flatMap((workspaceId) => {
    const workspace = config.workspaces[workspaceId];
    return workspace && !isBlockedWorkspace(config, workspaceId) ? [workspace] : [];
  });
const snapshotConfig = <Repo extends ServerCatalogRepo>(
  snapshot: Pick<WorkspaceCatalogSnapshot, "workspaceOrder" | "activeWorkspace"> & {
    workspaces: Repo[];
  },
): CatalogConfig<Repo> => ({
  workspaceOrder: snapshot.workspaceOrder,
  activeWorkspace: snapshot.activeWorkspace,
  workspaces: Object.fromEntries(
    snapshot.workspaces.map((workspace) => [workspace.workspaceId, workspace]),
  ),
});
/** The IDs of the open workspaces of a snapshot, in the order of the workspace rail. */
export const openWorkspaceIdsOf = (snapshot: ServerCatalogSnapshot): string[] =>
  openWorkspacesInEffectiveOrder(snapshotConfig(snapshot)).map(({ workspaceId }) => workspaceId);
export const buildWorkspaceCatalog = (snapshot: WorkspaceCatalogSnapshot): WorkspaceCatalog => {
  const config = snapshotConfig(snapshot);
  const records = workspaceRecordsInEffectiveOrder(config);
  return {
    catalogRevision: snapshot.catalogRevision,
    openWorkspaces: records.filter((record) => !isBlockedWorkspace(config, record.workspaceId)),
    closedWorkspaces: records.filter(
      (record) =>
        isClosedWorkspace(config, record.workspaceId) &&
        !isIncompleteRemoval(config, record.workspaceId),
    ),
    incompleteRemovals: records.flatMap((workspace) => {
      const record = config.workspaces[workspace.workspaceId]?.removal;
      return record ? [{ workspace, record }] : [];
    }),
  };
};
export const firstOpenWorkspaceId = (
  config: CatalogState,
  excludedWorkspaceId?: string,
): string | undefined =>
  sortedWorkspaceIds(config).find(
    (workspaceId) =>
      workspaceId !== excludedWorkspaceId &&
      config.workspaces[workspaceId] &&
      !isBlockedWorkspace(config, workspaceId),
  );
export const workspacePathResolution = (
  config: Pick<WorkspaceCatalogSnapshot, "activeWorkspace">,
  repoConfig: ReportedCatalogRepo,
): WorkspacePathResolution => {
  if (repoConfig.removal) {
    return {
      kind: "removing",
      removal: {
        workspace: workspaceRecordFromRepo(config, repoConfig.workspaceId, repoConfig),
        record: repoConfig.removal,
      },
    };
  }
  return {
    kind: repoConfig.closed ? "closed" : "open",
    workspace: workspaceRecordFromRepo(config, repoConfig.workspaceId, repoConfig),
  };
};

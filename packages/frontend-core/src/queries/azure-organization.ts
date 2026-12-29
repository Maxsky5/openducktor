import type {
  AzureDevOpsRepository,
  AzureOrganizationConnection,
  SettingsSnapshot,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { isAzureDevOpsRepository } from "@openducktor/core";
import { queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { skippedQueryOptions } from "./skipped-query";

/** A workspace whose saved Azure DevOps Services connection the user can choose. */
export type AzureConnectionSource = {
  workspaceId: string;
  workspaceName: string;
  repository: AzureDevOpsRepository;
};

/** The host accepts the connections of open workspaces only. */
export const azureConnectionSources = (
  snapshot: SettingsSnapshot,
  openWorkspaces: readonly WorkspaceRecord[],
): AzureConnectionSource[] =>
  openWorkspaces.flatMap(({ workspaceId, workspaceName }) => {
    const git = snapshot.workspaces[workspaceId]?.git;
    const repository = git?.provider?.enabled ? git.provider.repository : undefined;
    return repository && isAzureDevOpsRepository(repository) && repository.deployment === "services"
      ? [{ workspaceId, workspaceName, repository }]
      : [];
  });

/** Names the account of the connection that the user chose. It does not use the connection. */
export const azureSourceConnectionQueryOptions = ({
  workspaceId,
  repository,
}: AzureConnectionSource) =>
  queryOptions({
    queryKey: ["azure-source-connection", workspaceId, repository],
    queryFn: ({ client }) =>
      connectionHost(client).workspaceGetAzureDevOpsConnection({ workspaceId, repository }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

export const azureOrganizationConnectionKey = (connectionId: string | null) =>
  ["azure-organization-connection", connectionId] as const;

/**
 * An open connection. The caller seeds it from the open reply and the sign-in event. A reconnect
 * reads it again, as each active host query.
 */
export const azureOrganizationConnectionQueryOptions = (connectionId: string | null) =>
  connectionId === null
    ? skippedQueryOptions<AzureOrganizationConnection>({
        queryKey: azureOrganizationConnectionKey(null),
        staleTime: Number.POSITIVE_INFINITY,
      })
    : queryOptions<AzureOrganizationConnection>({
        queryKey: azureOrganizationConnectionKey(connectionId),
        queryFn: ({ client }) =>
          connectionHost(client).azureOrganizationConnectionGet({ connectionId }),
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      });

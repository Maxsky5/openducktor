import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
  type WorkspaceSessionExternalListInput,
} from "@openducktor/contracts";
import { type QueryKey, queryOptions, skipToken } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

export const workspaceSessionExternalQueryKeys = {
  all: ["workspace-session-external"] as const,
  /** True for an import discovery key of this runtime kind in any workspace. */
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === workspaceSessionExternalQueryKeys.all[0] && key[2] === runtimeKind,
  /** True for an import discovery key of this runtime profile in any workspace. */
  matchesRuntimeProfile: (key: QueryKey, runtimeProfileId: RuntimeProfileId): boolean =>
    key[0] === workspaceSessionExternalQueryKeys.all[0] && key[3] === runtimeProfileId,
};

export const workspaceSessionExternalQueryOptions = (
  input: WorkspaceSessionExternalListInput | null,
) =>
  queryOptions({
    queryKey: input
      ? [
          ...workspaceSessionExternalQueryKeys.all,
          input.workspaceId,
          input.runtimeKind,
          resolveRuntimeProfileId(input.runtimeKind, input.runtimeProfileId),
          input.runnerId,
          input.catalogRequestId,
          input.search,
          input.cursor ?? null,
          input.pageSize,
        ]
      : [...workspaceSessionExternalQueryKeys.all, "skipped"],
    queryFn: input
      ? ({ client }) => connectionHost(client).workspaceSessionExternalList(input)
      : skipToken,
    staleTime: Infinity,
    gcTime: 0,
  });

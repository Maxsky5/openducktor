import {
  type AgentSessionLiveEnvelope,
  REMOTE_SUBAGENTS_CAPABILITY,
  type SubagentLink,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { subagentChat } from "@openducktor/core";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";
import { createSessionListQueries } from "./session-list-queries";
import { invalidateSideChatDirectory } from "./session-directory";

type Change = Extract<AgentSessionLiveEnvelope, { type: "subagent_link_changed" }>;
const { sessionQueryOptions, retainUpdate } = createSessionListQueries<Change>();
const skippedInventory = skippedQueryOptions<SubagentLink[]>({
  queryKey: ["subagents", SKIPPED_QUERY_KEY_SEGMENT, "inventory"],
  staleTime: Number.POSITIVE_INFINITY,
});
export const subagentQueryKeys = { all: ["subagents"] as const };
const inventoryKey = ({ workspaceId }: WorkspaceRef) =>
  [...subagentQueryKeys.all, workspaceId] as const;
const EMPTY: SubagentLink[] = [];

function applyChange(links: SubagentLink[], { subagentId, link }: Change) {
  const next = links.filter((entry) => entry.subagentId !== subagentId);
  if (link) next.push(link);
  return next;
}

export const subagentInventoryOptions = (scope: WorkspaceRef) =>
  queryOptions<SubagentLink[]>({
    ...sessionQueryOptions(
      inventoryKey(scope),
      (client) => connectionHost(client).subagentsList({ workspaceId: scope.workspaceId }),
      applyChange,
      ({ subagentId }) => subagentId,
    ),
    staleTime: Number.POSITIVE_INFINITY,
    retryOnMount: false,
  });

export { isSubagentChat, subagentChat, type SubagentChat } from "@openducktor/core";

export function useSubagentInventory(scope: WorkspaceRef | null) {
  const enabled = useHostCapability(REMOTE_SUBAGENTS_CAPABILITY) && scope !== null;
  const query = useQuery(enabled ? subagentInventoryOptions(scope) : skippedInventory);
  const links = enabled ? (query.data ?? EMPTY) : EMPTY;
  const children = useMemo(() => links.map(subagentChat), [links]);
  return {
    links,
    children,
    ready: !enabled || (query.isSuccess && !query.isFetching),
    error: enabled ? query.error : null,
  };
}

export function cachedSubagents(client: QueryClient, workspace: WorkspaceRef) {
  return client.getQueryData<SubagentLink[]>(inventoryKey(workspace)) ?? EMPTY;
}

export function updateSubagentLink(client: QueryClient, change: Change) {
  const key = inventoryKey(change);
  const old = cachedSubagents(client, change).find((link) => link.subagentId === change.subagentId);
  retainUpdate(client, key, change.subagentId, change);
  client.setQueryData<SubagentLink[]>(key, (current) => current && applyChange(current, change));
  void invalidateSideChatDirectory(
    client,
    change.workspaceId,
    old && subagentChat(old),
    change.link && subagentChat(change.link),
    change.subagentId,
    false,
  );
}

export function refreshSubagentInventory(
  client: QueryClient,
  workspaceId: string,
  refetchType: "none" | "active" = "active",
) {
  return client.invalidateQueries({ queryKey: inventoryKey({ workspaceId }), refetchType });
}

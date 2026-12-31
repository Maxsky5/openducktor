import {
  REMOTE_SIDE_CHATS_CAPABILITY,
  type AgentSessionLiveEnvelope,
  type SideChat,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { createSessionListQueries } from "./session-list-queries";
import { invalidateSideChatDirectory } from "./session-directory";

type RecordChange = Pick<
  Extract<AgentSessionLiveEnvelope, { type: "side_chat_record_changed" }>,
  "workspaceId" | "id" | "record"
>;
const { sessionQueryOptions, retainUpdate } = createSessionListQueries<RecordChange>();
export const sideChatQueryKeys = { all: ["side-chats"] as const };
const inventoryKey = ({ workspaceId }: WorkspaceRef) =>
  [...sideChatQueryKeys.all, workspaceId] as const;
const EMPTY: SideChat[] = [];

function applyChange(records: SideChat[], { id, record }: RecordChange) {
  const next = records.filter((entry) => entry.id !== id);
  if (record) next.push(record);
  return next;
}

export const sideChatInventoryOptions = (workspace: WorkspaceRef) =>
  queryOptions<SideChat[]>({
    ...sessionQueryOptions(
      inventoryKey(workspace),
      (client) => connectionHost(client).sideChatsList({ workspaceId: workspace.workspaceId }),
      applyChange,
      ({ id }) => id,
    ),
    staleTime: Number.POSITIVE_INFINITY,
    retryOnMount: false,
  });

export function useSideChatInventory(workspace: WorkspaceRef | null) {
  const supported = useHostCapability(REMOTE_SIDE_CHATS_CAPABILITY);
  const enabled = supported && workspace !== null;
  const query = useQuery({
    ...sideChatInventoryOptions(workspace ?? { workspaceId: "" }),
    enabled,
  });
  return {
    sideChats: enabled ? (query.data ?? EMPTY) : EMPTY,
    supported,
    ready: enabled && query.isSuccess && !query.isFetching,
    error: enabled ? query.error : null,
  };
}

export function cachedSideChats(client: QueryClient, workspace: WorkspaceRef) {
  return client.getQueryData<SideChat[]>(inventoryKey(workspace)) ?? EMPTY;
}

/** Start can return before the ordered event. Never overwrite a newer streamed record. */
export function admitSideChat(client: QueryClient, chat: SideChat) {
  if (cachedSideChats(client, chat.parent).some((entry) => entry.id === chat.id)) return;
  updateSideChat(client, {
    workspaceId: chat.parent.workspaceId,
    id: chat.id,
    record: chat,
  });
}

export function updateSideChat(client: QueryClient, change: RecordChange) {
  const key = inventoryKey(change);
  const previous = cachedSideChats(client, change).find((entry) => entry.id === change.id);
  retainUpdate(client, key, change.id, change);
  client.setQueryData<SideChat[]>(key, (current) => current && applyChange(current, change));
  void invalidateSideChatDirectory(client, change.workspaceId, previous, change.record, change.id);
}

export function refreshSideChatInventory(
  client: QueryClient,
  workspaceId: string,
  refetchType: "none" | "active" = "active",
) {
  return client.invalidateQueries({ queryKey: inventoryKey({ workspaceId }), refetchType });
}

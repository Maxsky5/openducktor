import type {
  SessionMcpServerOverrides,
  WorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import { createOptimisticWrites } from "../lib/optimistic-writes";
import { updateWorkspaceSessionQueries } from "../queries/workspace-sessions";

type PendingDraftMcpBarrier = () => Promise<void> | null;

const pendingDraftMcpBarriers = new WeakMap<QueryClient, Map<string, PendingDraftMcpBarrier>>();

const draftMcpBarrierKey = (workspaceId: string, sessionId: string): string =>
  `${workspaceId}\0${sessionId}`;

const registerPendingDraftMcpBarrier = (
  queryClient: QueryClient,
  key: string,
  barrier: PendingDraftMcpBarrier,
): void => {
  let bySession = pendingDraftMcpBarriers.get(queryClient);
  if (!bySession) {
    bySession = new Map();
    pendingDraftMcpBarriers.set(queryClient, bySession);
  }
  bySession.set(key, barrier);
};

const clearPendingDraftMcpBarrier = (
  queryClient: QueryClient,
  key: string,
  barrier: PendingDraftMcpBarrier,
): void => {
  const bySession = pendingDraftMcpBarriers.get(queryClient);
  if (bySession?.get(key) === barrier) bySession.delete(key);
};

/** Returns the in-flight draft MCP save promise for this session, or null when idle. */
export const pendingDraftMcpOverridesWrite = (
  queryClient: QueryClient,
  workspaceId: string,
  sessionId: string,
): Promise<void> | null =>
  pendingDraftMcpBarriers.get(queryClient)?.get(draftMcpBarrierKey(workspaceId, sessionId))?.() ??
  null;

/**
 * Optimistic save controller for a saved-but-unbound workspace session's per-session MCP
 * overrides across desktop, web, and mobile, matching `draftModelWrites`.
 */
export function useSavedDraftMcpOverrides({
  workspace,
  record,
  disabled = false,
  onSaveError,
}: {
  workspace: Pick<WorkspaceRef, "workspaceId">;
  record: WorkspaceSession;
  disabled?: boolean;
  onSaveError?: (message: string) => void;
}) {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const latestRecord = useRef(record);
  const [pending, setPending] = useState<{
    readonly overrides: SessionMcpServerOverrides | undefined;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  useLayoutEffect(() => {
    latestRecord.current = record;
  }, [record]);

  const [writes] = useState(() =>
    createOptimisticWrites<SessionMcpServerOverrides | undefined>({
      show: (overrides) => setPending({ overrides }),
      readConfirmed: () => latestRecord.current.mcpServerOverrides,
      onIdle: () => setPending(null),
    }),
  );

  const saveDraftMcpServers = useCallback(
    async (next: SessionMcpServerOverrides | undefined): Promise<void> => {
      if (disabled) return;
      setSaveError(null);
      const shown = latestRecord.current;
      const key = draftMcpBarrierKey(workspace.workspaceId, shown.id);
      registerPendingDraftMcpBarrier(queryClient, key, writes.settled);
      try {
        await writes.write(next, async () => {
          const saved = await host.workspaceSessionSetDraftMcpServers({
            workspaceId: workspace.workspaceId,
            sessionId: shown.id,
            mcpServerOverrides: next ?? {},
          });
          updateWorkspaceSessionQueries(queryClient, workspace.workspaceId, saved);
          return saved.mcpServerOverrides;
        });
      } catch (cause: unknown) {
        const message = errorMessage(cause);
        setSaveError(message);
        onSaveError?.(message);
        throw cause;
      } finally {
        if (writes.settled() === null)
          clearPendingDraftMcpBarrier(queryClient, key, writes.settled);
      }
    },
    [disabled, host, onSaveError, queryClient, workspace.workspaceId, writes],
  );

  return {
    overrides: pending ? pending.overrides : record.mcpServerOverrides,
    saveError,
    saving: pending !== null,
    saveDraftMcpServers,
  };
}

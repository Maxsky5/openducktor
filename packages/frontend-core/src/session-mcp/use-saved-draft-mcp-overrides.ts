import type {
  SessionMcpServerOverrides,
  WorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import { createOptimisticWrites } from "../lib/optimistic-writes";
import { updateWorkspaceSessionQueries } from "../queries/workspace-sessions";

/**
 * Optimistic save controller for a saved-but-unbound workspace session's per-session MCP
 * overrides across desktop, web, and mobile, matching `draftModelWrites`.
 */
export function useSavedDraftMcpOverrides({
  workspace,
  record,
  disabled = false,
  guardBeforeSave,
  onSaveError,
  onClearError,
}: {
  workspace: Pick<WorkspaceRef, "workspaceId">;
  record: WorkspaceSession;
  disabled?: boolean;
  guardBeforeSave?: () => void;
  onSaveError?: (message: string) => void;
  onClearError?: () => void;
}) {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const latestRecord = useRef(record);
  const [pending, setPending] = useState<{
    readonly overrides: SessionMcpServerOverrides | undefined;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const writesRef = useRef<ReturnType<
    typeof createOptimisticWrites<SessionMcpServerOverrides | undefined>
  > | null>(null);

  useLayoutEffect(() => {
    latestRecord.current = record;
  }, [record]);

  const ensureWrites = useCallback(() => {
    if (!writesRef.current) {
      writesRef.current = createOptimisticWrites<SessionMcpServerOverrides | undefined>({
        show: (overrides) => setPending({ overrides }),
        readConfirmed: () => latestRecord.current.mcpServerOverrides,
        onIdle: () => setPending(null),
      });
    }
    return writesRef.current;
  }, []);

  const settled = useCallback(() => ensureWrites().settled(), [ensureWrites]);

  const saveDraftMcpServers = useCallback(
    async (next: SessionMcpServerOverrides | undefined): Promise<void> => {
      if (disabled) return;
      guardBeforeSave?.();
      setSaveError(null);
      onClearError?.();
      const shown = latestRecord.current;
      try {
        await ensureWrites().write(next, async () => {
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
      }
    },
    [
      disabled,
      ensureWrites,
      guardBeforeSave,
      host,
      onClearError,
      onSaveError,
      queryClient,
      workspace.workspaceId,
    ],
  );

  return {
    overrides: pending ? pending.overrides : record.mcpServerOverrides,
    saveError,
    saving: pending !== null,
    saveDraftMcpServers,
    settled,
  };
}

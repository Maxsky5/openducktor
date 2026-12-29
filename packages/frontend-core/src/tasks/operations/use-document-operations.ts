import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ActiveWorkspace } from "../../types/session-slices";
import { createDocumentSaveGuard, loadTaskDocumentFromQuery } from "../../queries/documents";
import { refreshArtifactQueries } from "../../queries/artifacts";
import { requireWorkspaceRef } from "./task-operations-model";
import { useHostClient } from "../../connection/client-connection-react";
import type { HostClient } from "@openducktor/host-client";
import type { DocumentStateContextValue } from "../../types/state-slices";

export type DocumentOperationsHost = Pick<HostClient, "workflowArtifactSave">;

type CreateDocumentOperationsArgs = {
  activeWorkspaceId: string | null;
  host: DocumentOperationsHost;
  queryClient: QueryClient;
};

/** A save keeps the workflow status. It sends no workflow event. */
export const createDocumentOperations = ({
  activeWorkspaceId,
  host,
  queryClient,
}: CreateDocumentOperationsArgs): DocumentStateContextValue => ({
  loadDocument: async (taskId, code) =>
    loadTaskDocumentFromQuery(queryClient, requireWorkspaceRef(activeWorkspaceId), taskId, code),
  saveDocument: async (taskId, code, markdown) => {
    const scope = requireWorkspaceRef(activeWorkspaceId);
    const acceptSave = createDocumentSaveGuard(queryClient, scope, taskId, code);
    const saved = await host.workflowArtifactSave({
      ...scope,
      taskId,
      code,
      markdown,
      submit: false,
    });
    acceptSave({ markdown, ...saved });
    await refreshArtifactQueries(
      queryClient,
      scope,
      [{ taskId, artifactIds: [], removedArtifactIds: [] }],
      [],
      saved.cursor,
    );
    return { updatedAt: saved.updatedAt };
  },
});

export function useDocumentOperations({
  activeWorkspace,
}: {
  activeWorkspace: ActiveWorkspace | null;
}): DocumentStateContextValue {
  const queryClient = useQueryClient();
  const host = useHostClient();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;

  return useMemo(
    () =>
      createDocumentOperations({
        activeWorkspaceId,
        host,
        queryClient,
      }),
    [activeWorkspaceId, host, queryClient],
  );
}

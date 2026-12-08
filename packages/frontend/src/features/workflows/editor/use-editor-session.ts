import type { WorkflowDocumentView } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workflowDocumentQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { recordOwnWorkflowDraftSave } from "@openducktor/frontend-core/queries/workflow-library-changes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { workflowPath } from "../workflow-routes";
import { createEditorSession, type EditorSession } from "./editor-session";

/** Shows a failed read of the host draft after a library change. */
export const reportHostSyncError = (cause: unknown): void => {
  toast.error("The workflow did not update from the host", { description: errorMessage(cause) });
};

/**
 * The editor session of a route. It seeds once from a document read, which a hover on the
 * workflow list or the version menu can start before the open. Until the read of a new route
 * ends, the open session stays. A renamed draft-only workflow moves its route, and the
 * open session stays. `reload` loads the host document into the same session after a publication
 * or a discard.
 */
export const useEditorSession = (workflowId: string, routeVersion: number | null) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const client = useHostClient();
  const [session, setSession] = useState<EditorSession | null>(null);
  const matches =
    session !== null && session.routeId === workflowId && session.routeVersion === routeVersion;
  const documentQuery = useQuery({
    ...workflowDocumentQueryOptions(workflowId, routeVersion),
    enabled: !matches,
  });

  const createSession = useCallback(
    (seed: WorkflowDocumentView, sessionVersion: number | null, viewKey: number | null) =>
      createEditorSession(seed, sessionVersion, viewKey, {
        saveDraft: (id, document, baseline) =>
          recordOwnWorkflowDraftSave(
            queryClient,
            id,
            client.workflowDraftSave({ workflowId: id, document, ...baseline }),
            // A baseline without a draft time is the first save: it creates the draft. A save
            // without a baseline keeps local edits over a host draft that can be gone by now.
            {
              createsDraft: baseline === undefined || baseline.expectedDraftUpdatedAtMs === null,
            },
          ),
        readDocument: (id) => client.workflowDocumentGet({ workflowId: id }),
        reportError: reportHostSyncError,
        onWorkflowIdChange: (savedId) => {
          setSession((current) => (current === null ? current : { ...current, routeId: savedId }));
          navigate(workflowPath(savedId), { replace: true });
        },
      }),
    [client, navigate, queryClient],
  );

  const freshSeed = documentQuery.isStale ? undefined : documentQuery.data;
  if (!matches && freshSeed?.workflowId === workflowId)
    setSession(
      createSession(
        freshSeed,
        routeVersion,
        session?.routeId === workflowId ? session.viewKey : null,
      ),
    );

  // A seed is used once. A later open of the workflow reads its document again, since the editor
  // saves changes that the cached read does not have. The key comes from the seeded session, not
  // from the route: a new route reads its own document, and a removal cancels that read.
  const seededId = session?.id;
  const seededRouteId = session?.routeId;
  const seededRouteVersion = session?.routeVersion;
  useEffect(() => {
    if (seededId === undefined || seededRouteId === undefined || seededRouteVersion === undefined)
      return;
    queryClient.removeQueries({
      queryKey: workflowDocumentQueryOptions(seededRouteId, seededRouteVersion).queryKey,
    });
  }, [queryClient, seededId, seededRouteId, seededRouteVersion]);

  const reload = useCallback(async () => {
    await session?.sync.reloadLatest();
  }, [session]);

  const error = documentQuery.isError ? documentQuery.error : null;
  return {
    // While the document of a new route loads, the open session stays on screen, so the page keeps
    // its layout instead of a skeleton. A failed read shows its error instead.
    session: matches || error === null ? session : null,
    /** The open session stays while the next route loads. It takes no edit then. */
    switching: session !== null && !matches && error === null,
    error,
    reload,
  };
};

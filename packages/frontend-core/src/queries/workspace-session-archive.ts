import { queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

export const workspaceSessionArchivePreviewQueryOptions = (
  workspaceId: string,
  sessionId: string,
) =>
  queryOptions({
    queryKey: ["workspace-session-archive-preview", workspaceId, sessionId] as const,
    queryFn: ({ client }) =>
      connectionHost(client).workspaceSessionArchivePreview({ workspaceId, sessionId }),
    staleTime: 0,
    // Each opening of the dialog reads again behind its loader. An older result would change on screen.
    gcTime: 0,
    retry: false,
  });

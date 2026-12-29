import type {
  SessionHtmlPreviewReadRequest,
  SessionHtmlPreviewReadResult,
} from "@openducktor/contracts";
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { use } from "react";
import { connectionHost } from "../connection/client-connection";
import { errorMessage } from "../lib/errors";
import { ToolPartSessionContext } from "../sessions/messages/use-tool-part-details";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";

export const sessionHtmlPreviewQueryKeys = {
  byId: ({ runnerId, workspaceId, previewId }: SessionHtmlPreviewReadRequest) =>
    ["session-html-preview", workspaceId, runnerId, previewId] as const,
  skipped: ["session-html-preview", SKIPPED_QUERY_KEY_SEGMENT] as const,
};

/**
 * Reads one immutable host-stored session HTML preview by workspace and preview ID, or a skipped
 * read without a scope.
 */
export const sessionHtmlPreviewQueryOptions = (
  scope: SessionHtmlPreviewReadRequest | null,
  queryClient: QueryClient,
) =>
  scope === null
    ? skippedQueryOptions<SessionHtmlPreviewReadResult, QueryKey>({
        queryKey: sessionHtmlPreviewQueryKeys.skipped,
        staleTime: Number.POSITIVE_INFINITY,
      })
    : queryOptions<SessionHtmlPreviewReadResult, Error, SessionHtmlPreviewReadResult, QueryKey>({
        queryKey: sessionHtmlPreviewQueryKeys.byId(scope),
        queryFn: () => connectionHost(queryClient).sessionHtmlPreviewRead(scope),
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
        refetchOnWindowFocus: false,
        meta: { skipHostRecovery: true },
      });

export type SessionHtmlPreviewState = {
  html: string | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
};

/**
 * Loads the stored HTML document for one `odt_publish_html` preview from the host, in the session
 * of the enclosing `ToolPartSessionContext`.
 */
export const useSessionHtmlPreview = (
  previewId: string,
  options?: { enabled?: boolean },
): SessionHtmlPreviewState => {
  const session = use(ToolPartSessionContext);
  const queryClient = useQueryClient();
  const scope =
    session && previewId
      ? { runnerId: session.runnerId, workspaceId: session.workspaceId, previewId }
      : null;
  const shouldFetch = options?.enabled !== false;

  const { data, error, isLoading, refetch } = useQuery({
    ...sessionHtmlPreviewQueryOptions(scope, queryClient),
    enabled: shouldFetch,
  });

  if (scope === null) {
    return {
      html: null,
      loading: false,
      error: "Cannot load this HTML preview without an active workspace session scope.",
      retry: () => {},
    };
  }

  return {
    html: data?.html ?? null,
    loading: shouldFetch && isLoading,
    error: shouldFetch && error ? errorMessage(error) : null,
    retry: () => {
      void refetch();
    },
  };
};

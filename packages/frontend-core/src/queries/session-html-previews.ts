import type {
  RunnerWorkspaceRef,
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
  all: ["session-html-preview"] as const,
  workspace: (workspaceId: string) => ["session-html-preview", workspaceId] as const,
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
        refetchOnWindowFocus: false,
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
  preview: SessionHtmlPreviewReadResult | null;
  html: string | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
};

const resolveSessionHtmlPreviewScope = (
  previewId: string,
  scopeOverride: RunnerWorkspaceRef | null | undefined,
  sessionScope: { workspaceId?: string | null } | null | undefined,
  session: Partial<RunnerWorkspaceRef> | null | undefined,
): SessionHtmlPreviewReadRequest | null => {
  const workspaceId =
    scopeOverride?.workspaceId ?? sessionScope?.workspaceId ?? session?.workspaceId ?? null;
  const runnerId = scopeOverride?.runnerId ?? session?.runnerId ?? null;
  if (workspaceId === null || runnerId === null || previewId.length === 0) return null;
  return { runnerId, workspaceId, previewId };
};

/**
 * Loads the stored HTML document for one `odt_publish_html` preview from the host.
 * Resolves the workspace scope from `scopeOverride` or the enclosing `ToolPartSessionContext`.
 */
export const useSessionHtmlPreview = (
  previewId: string,
  scopeOverride?: RunnerWorkspaceRef | null,
  options?: { enabled?: boolean },
): SessionHtmlPreviewState => {
  const session = use(ToolPartSessionContext);
  const queryClient = useQueryClient();
  const scope = resolveSessionHtmlPreviewScope(
    previewId,
    scopeOverride,
    session?.sessionScope,
    session,
  );
  const shouldFetch = options?.enabled !== false;

  const { data, error, isLoading, refetch } = useQuery({
    ...sessionHtmlPreviewQueryOptions(scope, queryClient),
    enabled: shouldFetch,
  });

  if (scope === null) {
    return {
      preview: null,
      html: null,
      loading: false,
      error: "Cannot load this HTML preview without an active workspace session scope.",
      retry: () => {},
    };
  }

  return {
    preview: data ?? null,
    html: data?.html ?? null,
    loading: shouldFetch && isLoading,
    error: shouldFetch && error ? errorMessage(error) : null,
    retry: () => {
      void refetch();
    },
  };
};

import { REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { use, useCallback } from "react";
import { useRemoteHostCapability } from "../../connection/use-host-capability";
import { toAgentSessionIdentity } from "../../lib/agent-session-identity";
import { useIsRuntimeReady } from "../../lib/use-runtime-readiness";
import {
  runtimeSessionHistoryRefQueryOptions,
  sessionHistoryPagesQueryOptions,
  sessionHistoryQueryOptions,
} from "../../queries/agent-session-history";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { useSessionHistoryPreload } from "../agent-orchestrator/history/use-session-history-preload";
import { runOrchestratorSideEffect } from "../agent-orchestrator/support/async-side-effects";
import {
  AgentSessionHistoryPagingContext,
  useAgentOperationsContext,
  useAgentSessionsContext,
} from "../session-contexts";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { readonlyHistoryPageBounds } from "./use-readonly-paged-history";
import { getTranscriptScope } from "./use-runtime-transcript-session-history";

/**
 * A function that starts the history read of a child session before it opens, such as when the
 * finger touches its row. A session of the store runs the read of `useSessionHistoryPreload`. A
 * native subagent runs the queries of `useRuntimeTranscriptSessionHistory`.
 */
export const useSubagentHistoryPreload = (
  workspaceId: string,
): ((target: AgentSessionTranscriptTarget) => void) => {
  const store = useAgentSessionsContext();
  const queryClient = useQueryClient();
  const preloadStored = useSessionHistoryPreload();
  const isRuntimeReady = useIsRuntimeReady();
  const { readSessionHistory, readSessionHistoryPage } = useAgentOperationsContext();
  const usePagedHistory = useRemoteHostCapability(REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY);
  const pagingOptions = use(AgentSessionHistoryPagingContext);
  return useCallback(
    ({ subagentId, ...target }: AgentSessionTranscriptTarget) => {
      const scope = getTranscriptScope({
        session: store.getSessionSnapshot(target),
        targetScope: target.sessionScope ?? null,
      });
      if (subagentId || scope.storedSession) {
        preloadStored(target);
        return;
      }
      if (scope.kind === "conflict" || !isRuntimeReady(target.runtimeKind, target.runnerId)) return;
      const preload = async (): Promise<void> => {
        const ref = await queryClient.fetchQuery(
          runtimeSessionHistoryRefQueryOptions(
            { ...target, workspaceId, sessionScope: scope.sessionScope },
            () => queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
          ),
        );
        if (usePagedHistory) {
          await queryClient.prefetchInfiniteQuery(
            sessionHistoryPagesQueryOptions(
              { ...ref, ...readonlyHistoryPageBounds(pagingOptions) },
              readSessionHistoryPage,
              queryClient,
            ),
          );
        } else {
          await queryClient.prefetchQuery(
            sessionHistoryQueryOptions(ref, readSessionHistory, queryClient),
          );
        }
      };
      runOrchestratorSideEffect("subagent-history-preload", preload(), {
        tags: toAgentSessionIdentity(target),
      });
    },
    [
      isRuntimeReady,
      pagingOptions,
      preloadStored,
      queryClient,
      readSessionHistory,
      readSessionHistoryPage,
      store,
      usePagedHistory,
      workspaceId,
    ],
  );
};

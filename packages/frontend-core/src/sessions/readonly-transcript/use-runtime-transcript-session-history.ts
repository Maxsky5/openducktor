import { REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY } from "@openducktor/contracts";
import {
  type AgentSessionHistoryMessage,
  type AgentSessionScope,
  describeAgentSessionScope,
  type PolicyBoundSessionRef,
  resolveAgentSessionAssociationTransition,
  type RuntimeKind,
  type RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { use, useCallback, useMemo, useState } from "react";
import { useRemoteHostCapability } from "../../connection/use-host-capability";
import { matchesAgentSessionIdentity } from "../../lib/agent-session-identity";
import type { RuntimeReadinessState } from "../../lib/runtime-readiness";
import { useStableAgentSessionScope } from "../../lib/use-stable-agent-session-scope";
import { useRuntimeDefinitionsContext } from "../../app-state/app-state-contexts";
import { AgentSessionHistoryPagingContext, useAgentOperationsContext } from "../session-contexts";
import { sessionHistoryFailureFromError } from "../agent-orchestrator/history/session-history-loader";
import { useSelectedSessionHistoryLoad } from "../agent-orchestrator/history/use-selected-session-history-load";
import { toRuntimeWorkingDirectoryRef } from "../agent-orchestrator/support/session-runtime-ref";
import { resolveSessionRuntimeScope } from "../agent-orchestrator/support/session-runtime-scope";
import {
  type AgentSessionTranscriptEmptyReason,
  type AgentSessionTranscriptState,
  deriveRuntimeBoundTranscriptLoadingState,
  deriveLoadedAgentSessionTranscriptState,
} from "../agent-orchestrator/transcript/session-transcript-state";
import {
  runtimeSessionHistoryRefQueryOptions,
  SESSION_HISTORY_STALE_TIME_MS,
  sessionHistoryQueryOptions,
} from "../../queries/agent-session-history";
import { resolveRuntimeCatalogSurface, retryRuntimeCatalog } from "../../queries/runtime-catalog";
import { useRuntimeCatalogQuery } from "../../queries/use-runtime-catalog-query";
import { skippedQueryOptions } from "../../queries/skipped-query";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import type { AgentChatTranscriptSession } from "../transcript/agent-chat-transcript.types";
import { toAgentChatTranscriptSession } from "../transcript/agent-chat-transcript-session";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { withClaudeSkillMentions } from "../transcript/claude-skill-mentions";
import {
  createReadonlyTranscriptSession,
  mergeReadonlyRuntimeHistory,
} from "./readonly-transcript-session";
import { errorMessageFromUnknown } from "./runtime-transcript-error";
import { useReadonlyPagedHistory } from "./use-readonly-paged-history";

type UseRuntimeTranscriptSessionHistoryArgs = {
  isOpen: boolean;
  workspaceId: string | null;
  target: AgentSessionTranscriptTarget | null;
  runtimeReadinessState: RuntimeReadinessState;
  liveSession: AgentSessionState | null;
};

type RuntimeTranscriptSessionHistory = {
  session: AgentChatTranscriptSession | null;
  interactionSession: AgentSessionState | null;
  transcriptState: AgentSessionTranscriptState;
  retryHistory: (() => void) | null;
  isRetryingHistory: boolean;
  loadEarlierHistory: (() => void) | null;
  skillSurfaceError: string | null;
  retrySkills: (() => void) | null;
  isRetryingSkills: boolean;
  replyAgentApproval: AgentOperationsContextValue["replyAgentApproval"];
  answerAgentQuestion: AgentOperationsContextValue["answerAgentQuestion"];
};

export function useRuntimeTranscriptQueries(args: UseRuntimeTranscriptSessionHistoryArgs) {
  const { workspaceId, runtimeReadinessState } = args;
  const { readSessionHistory, readSessionHistoryPage } = useAgentOperationsContext();
  const pagingOptions = use(AgentSessionHistoryPagingContext);
  const queryClient = useQueryClient();
  const usePagedHistory = useRemoteHostCapability(REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY);
  const resolution = useTranscriptTargetResolution(args);
  const { stableTarget, emptyReason, matchingSession } = resolution;
  const targetScope = stableTarget?.sessionScope ?? null;
  const scopeResult = useMemo(
    () =>
      getTranscriptScope({
        session: matchingSession,
        targetScope,
      }),
    [matchingSession, targetScope],
  );
  const sessionScope = scopeResult.kind === "resolved" ? scopeResult.sessionScope : null;
  const storedSession = scopeResult.storedSession;
  useSelectedSessionHistoryLoad({ session: storedSession, runtimeReadinessState });
  const runtimeSessionRefInput = useMemo(() => {
    if (workspaceId === null || stableTarget === null || scopeResult.kind === "conflict") {
      return null;
    }
    return {
      ...stableTarget,
      workspaceId,
      sessionScope,
    };
  }, [workspaceId, scopeResult.kind, sessionScope, stableTarget]);
  const loadSettingsSnapshot = useCallback(
    () => queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
    [queryClient],
  );
  const runtimeSessionRefQuery = useQuery(
    runtimeSessionRefInput !== null && emptyReason === null
      ? runtimeSessionHistoryRefQueryOptions(runtimeSessionRefInput, loadSettingsSnapshot)
      : skippedRuntimeSessionRefQueryOptions,
  );
  const runtimeSessionRef = runtimeSessionRefQuery.data ?? null;
  const runtimePolicyError = runtimeSessionRefQuery.error
    ? errorMessageFromUnknown(runtimeSessionRefQuery.error, "Failed to resolve runtime policy.")
    : null;
  const shouldLoadHistory =
    emptyReason === null && runtimeSessionRef !== null && storedSession === null;
  const historyQuery = useQuery(
    getTranscriptHistoryQueryOptions({
      shouldLoadHistory: shouldLoadHistory && !usePagedHistory,
      runtimeReadinessState,
      runtimeSessionRef,
      readSessionHistory,
      queryClient,
    }),
  );
  const pagedHistoryQuery = useReadonlyPagedHistory({
    enabled: shouldLoadHistory && runtimeReadinessState === "ready" && usePagedHistory,
    runtimeSessionRef,
    readSessionHistoryPage,
    queryClient,
    pagingOptions,
  });
  return {
    resolution,
    scopeResult,
    runtimeSessionRef,
    runtimePolicyError,
    shouldLoadHistory,
    usePagedHistory,
    historyQuery,
    pagedHistoryQuery,
  };
}

export function useRuntimeTranscriptSessionHistory(
  args: UseRuntimeTranscriptSessionHistoryArgs,
): RuntimeTranscriptSessionHistory {
  const { runtimeReadinessState } = args;
  const {
    loadAgentSessionHistory,
    loadEarlierAgentSessionHistory,
    replyAgentApproval,
    answerAgentQuestion,
  } = useAgentOperationsContext();
  const { loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const queryClient = useQueryClient();
  const {
    resolution,
    scopeResult,
    runtimeSessionRef,
    runtimePolicyError,
    shouldLoadHistory,
    usePagedHistory,
    historyQuery,
    pagedHistoryQuery,
  } = useRuntimeTranscriptQueries(args);
  const { stableTarget, emptyReason, matchingSession, targetRuntimeKind } = resolution;
  const { storedSession } = scopeResult;
  const runtimeRef = useMemo<RuntimeWorkingDirectoryRef | null>(
    () =>
      runtimeSessionRef === null
        ? null
        : toRuntimeWorkingDirectoryRef({
            runnerId: runtimeSessionRef.runnerId,
            workspaceId: runtimeSessionRef.workspaceId,
            runtimeKind: runtimeSessionRef.runtimeKind,
            runtimeProfileId: stableTarget?.runtimeProfileId,
            workingDirectory: runtimeSessionRef.workingDirectory,
            action: "read the transcript runtime catalog",
          }),
    [runtimeSessionRef, stableTarget?.runtimeProfileId],
  );
  const loadedHistoryData = usePagedHistory ? pagedHistoryQuery.messages : historyQuery.data;
  const historyReadError = usePagedHistory ? pagedHistoryQuery.initialError : historyQuery.error;
  const [retriedFailure, setRetriedFailure] = useState<{
    ref: PolicyBoundSessionRef;
    error: Error;
  } | null>(null);
  // A new read of a query without data clears its error. The failure stays until the retry ends, so
  // its notice keeps its place.
  const loadedHistoryError =
    historyReadError ??
    (retriedFailure !== null && retriedFailure.ref === runtimeSessionRef
      ? retriedFailure.error
      : null);
  const isFetchingHistory = usePagedHistory
    ? pagedHistoryQuery.isFetching
    : historyQuery.isFetching;
  const refetchHistory = usePagedHistory ? pagedHistoryQuery.refetch : historyQuery.refetch;
  const skillsQuery = useRuntimeCatalogQuery({
    runtimeRef: skillsRuntimeRef({
      emptyReason,
      runtimeReadinessState,
      targetRuntimeKind,
      runtimeRef,
    }),
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  const skillSurface = resolveRuntimeCatalogSurface(skillsQuery.data?.skills, skillsQuery.error);
  const session = useMemo(() => {
    let transcriptSession: AgentChatTranscriptSession | null = null;
    if (matchingSession !== null) {
      const base =
        storedSession === null && loadedHistoryData
          ? mergeReadonlyRuntimeHistory(matchingSession, loadedHistoryData)
          : matchingSession;
      transcriptSession = toAgentChatTranscriptSession(base);
      if (storedSession === null && usePagedHistory && pagedHistoryQuery.historyPagination) {
        transcriptSession = {
          ...transcriptSession,
          historyPagination: pagedHistoryQuery.historyPagination,
        };
      }
    } else if (shouldLoadHistory && loadedHistoryData && stableTarget !== null) {
      transcriptSession = createReadonlyTranscriptSession({
        ...stableTarget,
        history: loadedHistoryData,
        chatMessages: usePagedHistory ? pagedHistoryQuery.chatMessages : undefined,
        pendingQuestions: usePagedHistory ? pagedHistoryQuery.pendingQuestions : undefined,
        historyPagination: usePagedHistory ? pagedHistoryQuery.historyPagination : undefined,
      });
    }
    return transcriptSession
      ? {
          ...withClaudeSkillMentions(transcriptSession, skillSurface.catalog?.skills ?? []),
          skillReferences: skillSurface.catalog?.skills ?? [],
        }
      : null;
  }, [
    loadedHistoryData,
    matchingSession,
    pagedHistoryQuery.chatMessages,
    pagedHistoryQuery.historyPagination,
    pagedHistoryQuery.pendingQuestions,
    storedSession,
    shouldLoadHistory,
    skillSurface.catalog,
    stableTarget,
    usePagedHistory,
  ]);
  const transcriptState = useMemo(
    () =>
      getTranscriptState({
        scopeResult,
        storedSession,
        session,
        emptyReason,
        runtimePolicyError,
        historyError: loadedHistoryError,
        runtimeReadinessState,
      }),
    [
      emptyReason,
      loadedHistoryError,
      runtimeReadinessState,
      runtimePolicyError,
      session,
      scopeResult,
      storedSession,
    ],
  );
  const retryHistory = useCallback(() => {
    if (storedSession !== null) {
      void loadAgentSessionHistory(storedSession);
    } else if (loadedHistoryError !== null && runtimeSessionRef !== null) {
      const failure = { ref: runtimeSessionRef, error: loadedHistoryError };
      setRetriedFailure(failure);
      void refetchHistory().finally(() =>
        setRetriedFailure((current) => (current === failure ? null : current)),
      );
    }
  }, [
    loadAgentSessionHistory,
    loadedHistoryError,
    refetchHistory,
    runtimeSessionRef,
    storedSession,
  ]);
  const loadEarlierHistory = useMemo<(() => void) | null>(() => {
    if (storedSession !== null) {
      return () => {
        void loadEarlierAgentSessionHistory(storedSession);
      };
    }
    return usePagedHistory ? pagedHistoryQuery.loadEarlier : null;
  }, [
    loadEarlierAgentSessionHistory,
    pagedHistoryQuery.loadEarlier,
    storedSession,
    usePagedHistory,
  ]);
  const [isRetryingSkills, setIsRetryingSkills] = useState(false);
  const retrySkills = useCallback(() => {
    if (runtimeRef === null) {
      return;
    }
    setIsRetryingSkills(true);
    void retryRuntimeCatalog({
      queryClient,
      runtimeRef,
      loadRuntimeCatalog: loadRepoRuntimeCatalog,
    }).finally(() => setIsRetryingSkills(false));
  }, [loadRepoRuntimeCatalog, queryClient, runtimeRef]);

  return {
    session,
    interactionSession: matchingSession,
    transcriptState,
    retryHistory:
      loadedHistoryError !== null || storedSession?.historyLoadFailure ? retryHistory : null,
    isRetryingHistory:
      isFetchingHistory ||
      storedSession?.historyLoadState === "loading" ||
      storedSession?.historyLoadState === "refreshing",
    loadEarlierHistory,
    skillSurfaceError: skillSurface.error,
    retrySkills: skillSurface.error !== null ? retrySkills : null,
    isRetryingSkills,
    replyAgentApproval,
    answerAgentQuestion,
  };
}

const useTranscriptTargetResolution = ({
  isOpen,
  workspaceId,
  target,
  liveSession,
}: {
  isOpen: boolean;
  workspaceId: string | null;
  target: AgentSessionTranscriptTarget | null;
  liveSession: AgentSessionState | null;
}) => {
  const targetRunnerId = target?.runnerId ?? null;
  const targetExternalSessionId = target?.externalSessionId ?? null;
  const targetRuntimeKind = target?.runtimeKind ?? null;
  const targetRuntimeProfileId = target?.runtimeProfileId;
  const targetWorkingDirectory = target?.workingDirectory ?? null;
  const targetSessionScope = useStableAgentSessionScope(target?.sessionScope);
  const stableTarget = useMemo<AgentSessionTranscriptTarget | null>(() => {
    if (
      targetRunnerId === null ||
      targetExternalSessionId === null ||
      targetRuntimeKind === null ||
      targetWorkingDirectory === null
    ) {
      return null;
    }
    const stableTarget: AgentSessionTranscriptTarget = {
      runnerId: targetRunnerId,
      externalSessionId: targetExternalSessionId,
      runtimeKind: targetRuntimeKind,
      workingDirectory: targetWorkingDirectory,
    };
    if (targetRuntimeProfileId !== undefined) {
      stableTarget.runtimeProfileId = targetRuntimeProfileId;
    }
    if (targetSessionScope) {
      stableTarget.sessionScope = targetSessionScope;
    }
    return stableTarget;
  }, [
    targetExternalSessionId,
    targetRunnerId,
    targetRuntimeKind,
    targetRuntimeProfileId,
    targetSessionScope,
    targetWorkingDirectory,
  ]);
  let emptyReason: AgentSessionTranscriptEmptyReason | null = null;
  if (!isOpen) {
    emptyReason = "inactive";
  } else if (workspaceId === null || stableTarget === null) {
    emptyReason = "unavailable";
  }
  const matchingSession =
    emptyReason === null &&
    stableTarget !== null &&
    liveSession !== null &&
    matchesAgentSessionIdentity(liveSession, stableTarget)
      ? liveSession
      : null;
  return { stableTarget, emptyReason, matchingSession, targetRuntimeKind };
};

/**
 * Only an active Claude transcript reads runtime skills, to restore its skill mentions. A runtime
 * that is not ready gets no ref, so the view shows no earlier read error and no retry.
 */
const skillsRuntimeRef = ({
  emptyReason,
  runtimeReadinessState,
  targetRuntimeKind,
  runtimeRef,
}: {
  emptyReason: AgentSessionTranscriptEmptyReason | null;
  runtimeReadinessState: RuntimeReadinessState;
  targetRuntimeKind: RuntimeKind | null;
  runtimeRef: RuntimeWorkingDirectoryRef | null;
}): RuntimeWorkingDirectoryRef | null =>
  emptyReason === null && runtimeReadinessState === "ready" && targetRuntimeKind === "claude"
    ? runtimeRef
    : null;

type TranscriptScopeResult =
  | {
      kind: "resolved";
      sessionScope: AgentSessionScope | null;
      storedSession: AgentSessionState | null;
    }
  | { kind: "conflict"; message: string; storedSession: null };

const getTranscriptHistoryQueryOptions = ({
  shouldLoadHistory,
  runtimeReadinessState,
  runtimeSessionRef,
  readSessionHistory,
  queryClient,
}: {
  shouldLoadHistory: boolean;
  runtimeReadinessState: RuntimeReadinessState;
  runtimeSessionRef: PolicyBoundSessionRef | null;
  readSessionHistory: AgentOperationsContextValue["readSessionHistory"];
  queryClient: QueryClient;
}): ReturnType<typeof sessionHistoryQueryOptions> | typeof skippedTranscriptHistoryQueryOptions =>
  shouldLoadHistory && runtimeReadinessState === "ready" && runtimeSessionRef !== null
    ? sessionHistoryQueryOptions(runtimeSessionRef, readSessionHistory, queryClient)
    : skippedTranscriptHistoryQueryOptions;

const getTranscriptState = ({
  scopeResult,
  storedSession,
  session,
  emptyReason,
  runtimePolicyError,
  historyError,
  runtimeReadinessState,
}: {
  scopeResult: TranscriptScopeResult;
  storedSession: AgentSessionState | null;
  session: AgentChatTranscriptSession | null;
  emptyReason: AgentSessionTranscriptEmptyReason | null;
  runtimePolicyError: string | null;
  historyError: Error | null;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState => {
  if (scopeResult.kind === "conflict") {
    return { kind: "failed", message: scopeResult.message };
  }
  if (storedSession !== null) {
    return deriveLoadedAgentSessionTranscriptState({
      session: storedSession,
      runtimeReadinessState,
    });
  }
  if (session !== null) {
    const failure = runtimePolicyError ?? historyError;
    return failure !== null && runtimeReadinessState === "ready"
      ? { kind: "visible", historyFailure: sessionHistoryFailureFromError(failure) }
      : { kind: "visible" };
  }
  if (emptyReason !== null) {
    return { kind: "empty", reason: emptyReason };
  }
  if (runtimePolicyError !== null && runtimeReadinessState === "ready") {
    return { kind: "failed", message: runtimePolicyError };
  }
  if (historyError && runtimeReadinessState === "ready") {
    return {
      kind: "failed",
      message: errorMessageFromUnknown(historyError, "Failed to load transcript history."),
    };
  }
  return deriveRuntimeBoundTranscriptLoadingState({
    reason: "history",
    runtimeReadinessState,
  });
};

export const getTranscriptScope = ({
  session,
  targetScope,
}: {
  session: AgentSessionState | null;
  targetScope: AgentSessionScope | null;
}): TranscriptScopeResult => {
  if (session === null) {
    return { kind: "resolved", sessionScope: targetScope, storedSession: null };
  }
  let association = session.sessionAssociation;
  if (targetScope !== null) {
    const transition = resolveAgentSessionAssociationTransition(association, targetScope);
    if (transition.kind === "conflict") {
      return {
        kind: "conflict",
        message: `Cannot load transcript history for session '${session.externalSessionId}' because its registered ${describeAgentSessionScope(transition.previous)} does not match the requested ${describeAgentSessionScope(transition.incoming)}.`,
        storedSession: null,
      };
    }
    association = transition.association;
  }
  return {
    kind: "resolved",
    sessionScope: resolveSessionRuntimeScope(association),
    storedSession: session.sessionAssociation.kind === "unbound" ? null : session,
  };
};

const skippedTranscriptHistoryQueryOptions = skippedQueryOptions<AgentSessionHistoryMessage[]>({
  queryKey: ["runtime-transcript-session-history", "skipped"] as const,
  staleTime: SESSION_HISTORY_STALE_TIME_MS,
  refetchOnWindowFocus: false,
});

const skippedRuntimeSessionRefQueryOptions = skippedQueryOptions<PolicyBoundSessionRef>({
  queryKey: ["runtime-session-history-ref", "skipped"] as const,
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnWindowFocus: false,
});

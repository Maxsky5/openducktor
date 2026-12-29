import type { SessionHistoryFailure } from "@openducktor/contracts";
import type {
  AgentEnginePort,
  AgentSessionHistorySystemPromptContext,
  LoadAgentSessionHistoryPageInput,
  PolicyBoundSessionRef,
} from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import type { MutableRefObject } from "react";
import { errorMessage } from "../../../lib/errors";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import type { UpdateSession } from "../events/session-event-types";
import { type ReadSessionSnapshot, requireWorkspaceId } from "../support/session-invariants";
import {
  type LoadSettingsSnapshotForRuntimePolicy,
  type LoadWorkflowRoleForRuntimePolicy,
  resolveRuntimeSessionContextRef,
} from "../support/session-runtime-policy";
import { requireBoundSessionAssociation } from "../support/session-runtime-ref";
import { applyLoadedSessionHistory } from "../support/session-history-chat-messages";
import {
  applyLoadedSessionHistoryPage,
  prependEarlierSessionHistoryPage,
} from "../support/session-history-page-messages";
import { hasLoadedSessionHistory } from "../transcript/session-transcript-content";
import {
  abandonSessionHistoryLoad,
  claimSessionHistoryLoad,
  failSessionHistoryLoad,
} from "./session-history-load-policy";
import type { SessionHistoryReadGeneration } from "./session-history-read-generation";
import type { LoadSessionHistorySystemPromptContext } from "./workflow-session-history-policy";

export type SessionHistoryPagingOptions = {
  /** Maximum number of runtime messages requested per page. */
  limit: number;
  /** Target maximum UTF-8 JSON byte budget per page. */
  maxBytes: number;
  /** Set false on clients that omit the system prompt message from history reads. */
  includeSystemPrompt?: boolean;
};

export type SessionHistoryLoaderAdapter = Pick<
  AgentEnginePort,
  "loadSessionHistory" | "loadSessionHistoryPage"
>;

type CreateLoadAgentSessionHistoryArgs = {
  workspaceId: string | null;
  adapter: SessionHistoryLoaderAdapter;
  repoEpochRef: MutableRefObject<number>;
  currentWorkspaceIdRef: MutableRefObject<string | null>;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
  loadSystemPromptContext: LoadSessionHistorySystemPromptContext;
  loadSettingsSnapshot?: LoadSettingsSnapshotForRuntimePolicy;
  loadWorkflowRole?: LoadWorkflowRoleForRuntimePolicy;
  historyReadGeneration: SessionHistoryReadGeneration;
  resolveHistoryPaging?: (identity: AgentSessionIdentity) => SessionHistoryPagingOptions | null;
};

const SESSION_HISTORY_LOAD_LIMIT = 600;

type LoadSessionHistoryIntoStoreArgs = {
  workspaceId: string;
  adapter: SessionHistoryLoaderAdapter;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
  identity: AgentSessionIdentity;
  loadSettingsSnapshot?: LoadSettingsSnapshotForRuntimePolicy;
  loadWorkflowRole?: LoadWorkflowRoleForRuntimePolicy;
  loadSystemPromptContext?: LoadSessionHistorySystemPromptContext;
  isStaleRepoOperation: () => boolean;
  historyReadGeneration: SessionHistoryReadGeneration;
  resolveHistoryPaging?: (identity: AgentSessionIdentity) => SessionHistoryPagingOptions | null;
};

type ResolvedHistoryRequestContext = {
  readonly sessionRef: PolicyBoundSessionRef;
  readonly systemPromptContext: AgentSessionHistorySystemPromptContext | undefined;
};

const resolveHistoryRequestContext = async ({
  workspaceId,
  identity,
  readSessionSnapshot,
  includeSystemPrompt,
  loadSystemPromptContext,
  loadSettingsSnapshot,
  loadWorkflowRole,
  shouldStop,
}: {
  workspaceId: string;
  identity: AgentSessionIdentity;
  readSessionSnapshot: ReadSessionSnapshot;
  includeSystemPrompt: boolean;
  loadSystemPromptContext: LoadSessionHistorySystemPromptContext | undefined;
  loadSettingsSnapshot: LoadSettingsSnapshotForRuntimePolicy | undefined;
  loadWorkflowRole: LoadWorkflowRoleForRuntimePolicy | undefined;
  shouldStop: () => boolean;
}): Promise<ResolvedHistoryRequestContext | null> => {
  const initialSession = readSessionSnapshot(identity);
  if (!initialSession) return null;

  const systemPromptContext = includeSystemPrompt
    ? await loadSystemPromptContext?.(initialSession)
    : undefined;
  if (shouldStop()) return null;

  const sessionForHistory = readSessionSnapshot(identity);
  if (!sessionForHistory) return null;

  const sessionRef = await resolveRuntimeSessionContextRef(
    workspaceId,
    {
      identity: sessionForHistory,
      sessionAssociation: sessionForHistory.sessionAssociation,
      selectedModel: sessionForHistory.selectedModel,
    },
    loadSettingsSnapshot ??
      (() => {
        throw new Error("Settings snapshot loader is required to resolve session runtime policy.");
      }),
    loadWorkflowRole,
  );
  if (shouldStop()) return null;

  return { sessionRef, systemPromptContext };
};

const buildHistoryPageInput = ({
  sessionRef,
  paging,
  systemPromptContext,
  beforeMessageId,
}: {
  sessionRef: PolicyBoundSessionRef;
  paging: SessionHistoryPagingOptions;
  systemPromptContext: AgentSessionHistorySystemPromptContext | undefined;
  beforeMessageId?: string | undefined;
}): LoadAgentSessionHistoryPageInput => {
  const pageInput: LoadAgentSessionHistoryPageInput = {
    ...sessionRef,
    limit: paging.limit,
    maxBytes: paging.maxBytes,
  };
  if (beforeMessageId !== undefined) {
    pageInput.beforeMessageId = beforeMessageId;
  }
  if (paging.includeSystemPrompt !== undefined) {
    pageInput.includeSystemPrompt = paging.includeSystemPrompt;
  }
  if (systemPromptContext) {
    pageInput.systemPromptContext = systemPromptContext;
  }
  return pageInput;
};

export const loadSessionHistoryIntoStore = async ({
  workspaceId,
  adapter,
  readSessionSnapshot,
  updateSession,
  identity,
  loadSettingsSnapshot,
  loadWorkflowRole,
  loadSystemPromptContext,
  isStaleRepoOperation,
  historyReadGeneration,
  resolveHistoryPaging,
}: LoadSessionHistoryIntoStoreArgs): Promise<AgentSessionState | null> => {
  if (isStaleRepoOperation()) {
    return null;
  }

  const currentSession = readSessionSnapshot(identity);
  if (currentSession) {
    requireBoundSessionAssociation(currentSession, "load history");
  }

  let claimedLoad = false;
  updateSession(identity, (current) => {
    const claimed = claimSessionHistoryLoad(current);
    claimedLoad = claimed !== null;
    return claimed ?? current;
  });
  const loadingSession = readSessionSnapshot(identity);
  if (!loadingSession || !claimedLoad) return loadingSession;

  const readToken = historyReadGeneration.begin(identity);
  const isSupersededRead = (): boolean =>
    !historyReadGeneration.isLatest(identity, readToken) ||
    !["loading", "refreshing"].includes(readSessionSnapshot(identity)?.historyLoadState ?? "");
  const finishStaleHistoryLoad = (): null => {
    if (!isSupersededRead()) {
      updateSession(identity, abandonSessionHistoryLoad);
    }
    return null;
  };
  try {
    if (isStaleRepoOperation()) {
      return finishStaleHistoryLoad();
    }

    const paging = resolveHistoryPaging?.(identity) ?? null;
    const resolved = await resolveHistoryRequestContext({
      workspaceId,
      identity,
      readSessionSnapshot,
      includeSystemPrompt: paging?.includeSystemPrompt !== false,
      loadSystemPromptContext,
      loadSettingsSnapshot,
      loadWorkflowRole,
      shouldStop: () => isStaleRepoOperation() || isSupersededRead(),
    });
    if (isStaleRepoOperation()) {
      return finishStaleHistoryLoad();
    }
    if (isSupersededRead()) {
      return readSessionSnapshot(identity);
    }
    if (!resolved) {
      return finishStaleHistoryLoad();
    }

    const sessionAtReadStart = readSessionSnapshot(identity);
    const messagesAtReadStart = sessionAtReadStart?.messages;
    const questionsAtReadStart = sessionAtReadStart?.pendingQuestions;

    if (paging !== null) {
      const page = await adapter.loadSessionHistoryPage(
        buildHistoryPageInput({
          sessionRef: resolved.sessionRef,
          paging,
          systemPromptContext: resolved.systemPromptContext,
        }),
      );
      if (isStaleRepoOperation()) {
        return finishStaleHistoryLoad();
      }
      if (isSupersededRead()) {
        return readSessionSnapshot(identity);
      }
      updateSession(identity, (current) =>
        applyLoadedSessionHistoryPage(current, page, messagesAtReadStart, questionsAtReadStart),
      );
      return readSessionSnapshot(identity);
    }

    const historyInput: Parameters<typeof adapter.loadSessionHistory>[0] = {
      ...resolved.sessionRef,
      limit: SESSION_HISTORY_LOAD_LIMIT,
    };
    if (resolved.systemPromptContext) {
      historyInput.systemPromptContext = resolved.systemPromptContext;
    }
    const history = await adapter.loadSessionHistory(historyInput);
    if (isStaleRepoOperation()) {
      return finishStaleHistoryLoad();
    }
    if (isSupersededRead()) {
      return readSessionSnapshot(identity);
    }

    updateSession(identity, (current) =>
      applyLoadedSessionHistory(current, history, messagesAtReadStart, questionsAtReadStart),
    );
    return readSessionSnapshot(identity);
  } catch (error) {
    if (isStaleRepoOperation()) {
      return finishStaleHistoryLoad();
    }
    if (isSupersededRead()) {
      return readSessionSnapshot(identity);
    }
    updateSession(identity, (session) =>
      failSessionHistoryLoad(session, sessionHistoryFailureFromError(error)),
    );
    const failedSession = readSessionSnapshot(identity);
    return failedSession && hasLoadedSessionHistory(failedSession) ? failedSession : null;
  } finally {
    historyReadGeneration.finish(identity, readToken);
  }
};

export const loadEarlierSessionHistoryIntoStore = async ({
  workspaceId,
  adapter,
  readSessionSnapshot,
  updateSession,
  identity,
  loadSettingsSnapshot,
  loadWorkflowRole,
  loadSystemPromptContext,
  isStaleRepoOperation,
  resolveHistoryPaging,
}: Omit<
  LoadSessionHistoryIntoStoreArgs,
  "historyReadGeneration"
>): Promise<AgentSessionState | null> => {
  if (isStaleRepoOperation()) {
    return null;
  }

  const paging = resolveHistoryPaging?.(identity) ?? null;
  if (!paging) {
    return readSessionSnapshot(identity);
  }

  const currentSession = readSessionSnapshot(identity);
  if (!currentSession) {
    return null;
  }
  requireBoundSessionAssociation(currentSession, "load earlier history");

  let cursor: string | null = null;
  updateSession(identity, (current) => {
    const pagination = current.historyPagination;
    if (
      !pagination ||
      !pagination.hasEarlier ||
      !pagination.nextBeforeMessageId ||
      pagination.loadingEarlier
    ) {
      return current;
    }
    cursor = pagination.nextBeforeMessageId;
    return {
      ...current,
      historyPagination: {
        ...pagination,
        loadingEarlier: true,
        earlierError: null,
      },
    };
  });
  const requestedCursor: string | null = cursor;
  if (requestedCursor === null) {
    return readSessionSnapshot(identity);
  }

  const clearLoadingState = (): null => {
    updateSession(identity, (current) =>
      current.historyPagination?.loadingEarlier &&
      current.historyPagination.nextBeforeMessageId === requestedCursor
        ? {
            ...current,
            historyPagination: { ...current.historyPagination, loadingEarlier: false },
          }
        : current,
    );
    return null;
  };

  try {
    const resolved = await resolveHistoryRequestContext({
      workspaceId,
      identity,
      readSessionSnapshot,
      includeSystemPrompt: paging.includeSystemPrompt !== false,
      loadSystemPromptContext,
      loadSettingsSnapshot,
      loadWorkflowRole,
      shouldStop: isStaleRepoOperation,
    });
    if (isStaleRepoOperation()) {
      return clearLoadingState();
    }
    if (!resolved) {
      return null;
    }

    const page = await adapter.loadSessionHistoryPage(
      buildHistoryPageInput({
        sessionRef: resolved.sessionRef,
        paging,
        systemPromptContext: resolved.systemPromptContext,
        beforeMessageId: requestedCursor,
      }),
    );
    if (isStaleRepoOperation()) {
      return clearLoadingState();
    }

    updateSession(identity, (current) => {
      // Discard stale earlier-page replies if a concurrent reload or reset moved the cursor.
      if (
        !current.historyPagination?.loadingEarlier ||
        current.historyPagination.nextBeforeMessageId !== requestedCursor
      ) {
        return current;
      }
      return prependEarlierSessionHistoryPage(current, page, requestedCursor);
    });
    return readSessionSnapshot(identity);
  } catch (error) {
    if (isStaleRepoOperation()) {
      return clearLoadingState();
    }
    const message = errorMessage(error);
    updateSession(identity, (current) =>
      current.historyPagination &&
      current.historyPagination.loadingEarlier &&
      current.historyPagination.nextBeforeMessageId === requestedCursor
        ? {
            ...current,
            historyPagination: {
              ...current.historyPagination,
              loadingEarlier: false,
              earlierError: message,
            },
          }
        : current,
    );
    return readSessionSnapshot(identity);
  }
};

const createRepoScopedHistoryArgs = (
  args: Omit<CreateLoadAgentSessionHistoryArgs, "historyReadGeneration">,
  identity: AgentSessionIdentity,
): Omit<LoadSessionHistoryIntoStoreArgs, "historyReadGeneration"> => {
  const activeWorkspaceId = requireWorkspaceId(args.workspaceId);
  const repoEpochAtStart = args.repoEpochRef.current;
  const input: Omit<LoadSessionHistoryIntoStoreArgs, "historyReadGeneration"> = {
    workspaceId: activeWorkspaceId,
    adapter: args.adapter,
    readSessionSnapshot: args.readSessionSnapshot,
    updateSession: args.updateSession,
    identity,
    loadSystemPromptContext: args.loadSystemPromptContext,
    isStaleRepoOperation: () =>
      args.repoEpochRef.current !== repoEpochAtStart ||
      args.currentWorkspaceIdRef.current !== activeWorkspaceId,
  };
  if (args.loadSettingsSnapshot) input.loadSettingsSnapshot = args.loadSettingsSnapshot;
  if (args.loadWorkflowRole) input.loadWorkflowRole = args.loadWorkflowRole;
  if (args.resolveHistoryPaging) input.resolveHistoryPaging = args.resolveHistoryPaging;
  return input;
};

export const createLoadAgentSessionHistory =
  (
    args: CreateLoadAgentSessionHistoryArgs,
  ): ((identity: AgentSessionIdentity) => Promise<AgentSessionState | null>) =>
  async (identity) => {
    if (!args.readSessionSnapshot(identity)) {
      throw new Error(`Cannot load history for unknown session '${identity.externalSessionId}'.`);
    }
    return loadSessionHistoryIntoStore({
      ...createRepoScopedHistoryArgs(args, identity),
      historyReadGeneration: args.historyReadGeneration,
    });
  };

export const createLoadEarlierAgentSessionHistory =
  (
    args: Omit<CreateLoadAgentSessionHistoryArgs, "historyReadGeneration">,
  ): ((identity: AgentSessionIdentity) => Promise<AgentSessionState | null>) =>
  async (identity) => {
    if (!args.readSessionSnapshot(identity)) {
      return null;
    }
    return loadEarlierSessionHistoryIntoStore(createRepoScopedHistoryArgs(args, identity));
  };

export const sessionHistoryFailureFromError = (cause: unknown): SessionHistoryFailure => {
  if (cause instanceof HostInvokeError && cause.failure?.kind === "session_history") {
    return cause.failure.sessionHistoryFailure;
  }
  if (cause instanceof HostInvokeError && cause.failure?.kind === "runtime_query") {
    const failure = cause.failure.runtimeQueryFailure;
    return (
      failure.sessionHistoryFailure ?? {
        code: failure.code === "invalid_runtime_response" ? failure.code : "request_failed",
        summary: failure.summary,
        detail: failure.detail,
      }
    );
  }
  return {
    code: "request_failed",
    summary: "Conversation history could not be loaded.",
    detail: cause instanceof Error ? cause.message : String(cause),
  };
};

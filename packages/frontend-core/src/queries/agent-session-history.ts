import {
  resolveRuntimeProfileId,
  type RunnerWorkspaceRef,
  type RuntimeKind,
  type RuntimeProfileId,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import type {
  AgentSessionHistoryMessage,
  AgentSessionHistoryPage,
  AgentSessionScope,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionHistoryPageInput,
  PolicyBoundSessionRef,
} from "@openducktor/core";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  type QueryKey,
  queryOptions,
} from "@tanstack/react-query";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import { resolveAgentSessionRuntimePolicy } from "../sessions/agent-orchestrator/support/session-runtime-policy";
import { toRuntimeSessionRefWithPolicy } from "../sessions/agent-orchestrator/support/session-runtime-ref";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";
import { historyToChatMessages } from "../sessions/agent-orchestrator/support/session-history-chat-messages";
import { loadMessageSessions } from "../sessions/transcript/transcript-session-references";
import { loadTaskWorkflowRole } from "./task-workflow-context";
import {
  getSessionHistoryFreshnessTracker,
  type SessionHistoryVersion,
} from "./agent-session-history-freshness-tracker";

export const SESSION_HISTORY_STALE_TIME_MS = Number.POSITIVE_INFINITY;
/** Default page bounds of a chat that loads its history in pages. */
export const DEFAULT_HISTORY_PAGING = {
  limit: 600,
  maxBytes: 1_536 * 1024,
  includeSystemPrompt: true,
} as const;

/**
 * True for a runtime whose whole-history read keeps only the newest messages. A local host then
 * reads the history in pages, so the user can reach every message.
 */
export const LOCAL_HISTORY_IN_PAGES = {
  opencode: false,
  codex: false,
  claude: true,
  antigravity: true,
} as const satisfies Record<RuntimeKind, boolean>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type SessionHistoryPagesInput = DistributiveOmit<
  LoadAgentSessionHistoryPageInput,
  "beforeMessageId"
>;

const historyVersions = new WeakMap<AgentSessionHistoryMessage[], SessionHistoryVersion | null>();
const historyPageVersions = new WeakMap<AgentSessionHistoryPage, SessionHistoryVersion | null>();

export const agentSessionHistoryQueryKeys = {
  all: ["agent-session-history"] as const,
  /** Prefix key of the histories of one workspace on one runner. */
  workspace: ({ runnerId, workspaceId }: RunnerWorkspaceRef) =>
    ["agent-session-history", runnerId, workspaceId] as const,
  history: ({
    runnerId,
    workspaceId,
    runtimeKind,
    workingDirectory,
    externalSessionId,
    sessionScope,
    limit,
    systemPromptContext,
    systemPrompt,
    model,
    runtimePolicy,
  }: LoadAgentSessionHistoryInput) =>
    [
      ...agentSessionHistoryQueryKeys.workspace({ runnerId, workspaceId }),
      runtimeKind,
      normalizeWorkingDirectory(workingDirectory),
      externalSessionId,
      { sessionScope, limit, systemPromptContext, systemPrompt, model, runtimePolicy },
    ] as const,
  historyPage: ({
    runnerId,
    workspaceId,
    runtimeKind,
    workingDirectory,
    externalSessionId,
    sessionScope,
    limit,
    beforeMessageId,
    maxBytes,
    includeSystemPrompt,
    systemPromptContext,
    systemPrompt,
    model,
    runtimePolicy,
  }: LoadAgentSessionHistoryPageInput) =>
    [
      ...agentSessionHistoryQueryKeys.workspace({ runnerId, workspaceId }),
      runtimeKind,
      normalizeWorkingDirectory(workingDirectory),
      externalSessionId,
      "page",
      {
        sessionScope,
        limit,
        beforeMessageId,
        maxBytes,
        includeSystemPrompt,
        systemPromptContext,
        systemPrompt,
        model,
        runtimePolicy,
      },
    ] as const,
  historyPages: ({
    runnerId,
    workspaceId,
    runtimeKind,
    workingDirectory,
    externalSessionId,
    sessionScope,
    limit,
    maxBytes,
    includeSystemPrompt,
    systemPromptContext,
    systemPrompt,
    model,
    runtimePolicy,
  }: SessionHistoryPagesInput) =>
    [
      ...agentSessionHistoryQueryKeys.workspace({ runnerId, workspaceId }),
      runtimeKind,
      normalizeWorkingDirectory(workingDirectory),
      externalSessionId,
      "pages",
      {
        sessionScope,
        limit,
        maxBytes,
        includeSystemPrompt,
        systemPromptContext,
        systemPrompt,
        model,
        runtimePolicy,
      },
    ] as const,
  /** True for a history key of this runtime kind in any workspace or directory. */
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === agentSessionHistoryQueryKeys.all[0] && key[3] === runtimeKind,
};

export type RuntimeSessionHistoryRefInput = AgentSessionIdentity & {
  runtimeProfileId?: RuntimeProfileId | undefined;
  workspaceId: string;
  sessionScope: AgentSessionScope | null;
};

export const runtimeSessionHistoryRefQueryOptions = (
  input: RuntimeSessionHistoryRefInput,
  loadSettingsSnapshot: () => Promise<SettingsSnapshot>,
) =>
  queryOptions<PolicyBoundSessionRef, Error, PolicyBoundSessionRef, QueryKey>({
    queryKey: [
      "runtime-session-history-ref",
      input.runnerId,
      input.workspaceId,
      input.runtimeKind,
      resolveRuntimeProfileId(input.runtimeKind, input.runtimeProfileId),
      normalizeWorkingDirectory(input.workingDirectory),
      input.externalSessionId,
      input.sessionScope,
    ],
    queryFn: async ({ client }) => {
      const runtimePolicy = await resolveAgentSessionRuntimePolicy({
        runtimeKind: input.runtimeKind,
        sessionScope: input.sessionScope,
        loadSettingsSnapshot,
        loadWorkflowRole: async (taskId, roleId) => {
          if (input.sessionScope?.kind !== "workflow")
            throw new Error("A workflow session scope is required to load its role.");
          return loadTaskWorkflowRole(
            client,
            { workspaceId: input.sessionScope.workspaceId },
            taskId,
            roleId,
          );
        },
      });
      const sessionRef: PolicyBoundSessionRef = {
        ...toRuntimeSessionRefWithPolicy(input.workspaceId, input, runtimePolicy),
      };
      if (input.sessionScope) {
        sessionRef.sessionScope = input.sessionScope;
      }
      return sessionRef;
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

export const sessionHistoryQueryOptions = (
  session: LoadAgentSessionHistoryInput,
  readSessionHistory: (
    session: LoadAgentSessionHistoryInput,
  ) => Promise<AgentSessionHistoryMessage[]>,
  queryClient: QueryClient,
) =>
  queryOptions<AgentSessionHistoryMessage[], Error, AgentSessionHistoryMessage[], QueryKey>({
    queryKey: agentSessionHistoryQueryKeys.history(session),
    queryFn: async (): Promise<AgentSessionHistoryMessage[]> => {
      const version = getSessionHistoryFreshnessTracker(queryClient).getVersion(
        session.workspaceId,
        session,
      );
      const history = await readSessionHistory(session);
      historyVersions.set(history, version);
      const scope = session.sessionScope;
      if (scope) {
        // The store converts the history with the role of the session, so this conversion is the
        // same one.
        const role = scope.kind === "workflow" ? scope.role : null;
        await loadMessageSessions(
          queryClient,
          scope.workspaceId,
          historyToChatMessages(history, { role }),
        );
      }
      return history;
    },
    // Keep the response identity with its coverage token, including a cold read raced by events.
    structuralSharing: false,
    staleTime: (query) =>
      getSessionHistoryFreshnessTracker(queryClient).isCurrent(
        session.workspaceId,
        session,
        query.state.data ? (historyVersions.get(query.state.data) ?? null) : null,
      )
        ? SESSION_HISTORY_STALE_TIME_MS
        : 0,
    refetchOnWindowFocus: false,
  });

const loadSessionHistoryPageWithFreshness = async (
  session: LoadAgentSessionHistoryPageInput,
  readSessionHistoryPage: (
    session: LoadAgentSessionHistoryPageInput,
  ) => Promise<AgentSessionHistoryPage>,
  queryClient: QueryClient,
): Promise<AgentSessionHistoryPage> => {
  const isTailRead = session.beforeMessageId === undefined;
  const version = isTailRead
    ? getSessionHistoryFreshnessTracker(queryClient).getVersion(session.workspaceId, session)
    : null;
  const page = await readSessionHistoryPage(session);
  if (isTailRead) {
    historyPageVersions.set(page, version);
  }
  const scope = session.sessionScope;
  if (scope) {
    const role = scope.kind === "workflow" ? scope.role : null;
    await loadMessageSessions(
      queryClient,
      scope.workspaceId,
      historyToChatMessages(page.messages, { role }),
    );
  }
  return page;
};

const isTailHistoryPageCurrent = (
  queryClient: QueryClient,
  session: SessionHistoryPagesInput,
  tailPage: AgentSessionHistoryPage | undefined,
): boolean =>
  getSessionHistoryFreshnessTracker(queryClient).isCurrent(
    session.workspaceId,
    session,
    tailPage ? (historyPageVersions.get(tailPage) ?? null) : null,
  );

export const sessionHistoryPageQueryOptions = (
  session: LoadAgentSessionHistoryPageInput,
  readSessionHistoryPage: (
    session: LoadAgentSessionHistoryPageInput,
  ) => Promise<AgentSessionHistoryPage>,
  queryClient: QueryClient,
) =>
  queryOptions<AgentSessionHistoryPage, Error, AgentSessionHistoryPage, QueryKey>({
    queryKey: agentSessionHistoryQueryKeys.historyPage(session),
    queryFn: () =>
      loadSessionHistoryPageWithFreshness(session, readSessionHistoryPage, queryClient),
    structuralSharing: false,
    staleTime: (query) => {
      if (session.beforeMessageId !== undefined) {
        return SESSION_HISTORY_STALE_TIME_MS;
      }
      return isTailHistoryPageCurrent(queryClient, session, query.state.data)
        ? SESSION_HISTORY_STALE_TIME_MS
        : 0;
    },
    refetchOnWindowFocus: false,
  });

export const sessionHistoryPagesQueryOptions = (
  session: SessionHistoryPagesInput,
  readSessionHistoryPage: (
    session: LoadAgentSessionHistoryPageInput,
  ) => Promise<AgentSessionHistoryPage>,
  queryClient: QueryClient,
) =>
  infiniteQueryOptions<
    AgentSessionHistoryPage,
    Error,
    InfiniteData<AgentSessionHistoryPage, string | undefined>,
    QueryKey,
    string | undefined
  >({
    queryKey: agentSessionHistoryQueryKeys.historyPages(session),
    initialPageParam: undefined,
    queryFn: ({ pageParam }) =>
      loadSessionHistoryPageWithFreshness(
        pageParam === undefined ? session : { ...session, beforeMessageId: pageParam },
        readSessionHistoryPage,
        queryClient,
      ),
    getNextPageParam: (lastPage, _allPages, lastPageParam) => {
      if (!lastPage.hasEarlier || !lastPage.nextBeforeMessageId) return undefined;
      if (lastPage.nextBeforeMessageId === lastPageParam) return undefined;
      return lastPage.nextBeforeMessageId;
    },
    structuralSharing: false,
    staleTime: (query) =>
      isTailHistoryPageCurrent(queryClient, session, query.state.data?.pages[0])
        ? SESSION_HISTORY_STALE_TIME_MS
        : 0,
    refetchOnWindowFocus: false,
  });

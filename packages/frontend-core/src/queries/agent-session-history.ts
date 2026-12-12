import {
  resolveRuntimeProfileId,
  type RunnerWorkspaceRef,
  type RuntimeKind,
  type RuntimeProfileId,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import type {
  AgentSessionHistoryMessage,
  AgentSessionScope,
  LoadAgentSessionHistoryInput,
  PolicyBoundSessionRef,
} from "@openducktor/core";
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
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
const historyVersions = new WeakMap<AgentSessionHistoryMessage[], SessionHistoryVersion | null>();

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

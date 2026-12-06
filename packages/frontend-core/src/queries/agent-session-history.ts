import {
  resolveRuntimeProfileId,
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
  workspace: (repoPath: string) =>
    ["agent-session-history", normalizeWorkingDirectory(repoPath)] as const,
  history: ({
    repoPath,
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
      ...agentSessionHistoryQueryKeys.workspace(repoPath),
      runtimeKind,
      normalizeWorkingDirectory(workingDirectory),
      externalSessionId,
      { sessionScope, limit, systemPromptContext, systemPrompt, model, runtimePolicy },
    ] as const,
  /** True for a history key of this runtime kind in any workspace or directory. */
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === agentSessionHistoryQueryKeys.all[0] && key[2] === runtimeKind,
};

export type RuntimeSessionHistoryRefInput = AgentSessionIdentity & {
  runtimeProfileId?: RuntimeProfileId | undefined;
  repoPath: string;
  sessionScope: AgentSessionScope | null;
};

export const runtimeSessionHistoryRefQueryOptions = (
  input: RuntimeSessionHistoryRefInput,
  loadSettingsSnapshot: () => Promise<SettingsSnapshot>,
) =>
  queryOptions<PolicyBoundSessionRef, Error, PolicyBoundSessionRef, QueryKey>({
    queryKey: [
      "runtime-session-history-ref",
      normalizeWorkingDirectory(input.repoPath),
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
            { workspaceId: input.sessionScope.workspaceId, repoPath: input.repoPath },
            taskId,
            roleId,
          );
        },
      });
      const sessionRef: PolicyBoundSessionRef = {
        ...toRuntimeSessionRefWithPolicy(input.repoPath, input, runtimePolicy),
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
        session.repoPath,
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
        session.repoPath,
        session,
        query.state.data ? (historyVersions.get(query.state.data) ?? null) : null,
      )
        ? SESSION_HISTORY_STALE_TIME_MS
        : 0,
    refetchOnWindowFocus: false,
  });

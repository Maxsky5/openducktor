import type { AgentModelSelection, AgentSessionHistoryMessage } from "@openducktor/core";
import { runtimeReadinessTargetForRuntime } from "../../lib/runtime-readiness";
import { useRuntimeReadiness } from "../../lib/use-runtime-readiness";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import { useAgentSession } from "../session-store-hooks";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { useRuntimeTranscriptQueries } from "./use-runtime-transcript-session-history";

function childModel(session: AgentSessionState | null): AgentModelSelection | null {
  if (!session) return null;
  if (session.selectedModel) return session.selectedModel;
  for (let i = session.messages.items.length - 1; i >= 0; i--) {
    const meta = session.messages.items[i]?.meta;
    if (meta?.kind !== "assistant" && meta?.kind !== "user") continue;
    if (meta.modelId && meta.providerId) {
      return { modelId: meta.modelId, providerId: meta.providerId, variant: meta.variant };
    }
  }
  return null;
}

function resolveSubagentModelResult(input: {
  model: AgentModelSelection | null;
  failureSummary: string | undefined;
  runtimePolicyError: string | null;
  scopeConflictMessage: string | null;
  storedHistoryLoadState: AgentSessionState["historyLoadState"] | null;
  readinessState: string;
  readinessMessage: string | null;
  historyMessages: readonly AgentSessionHistoryMessage[] | undefined;
  historyError: Error | null;
  historyPending: boolean;
}) {
  if (input.model) return { model: input.model };
  if (input.scopeConflictMessage !== null) return { error: input.scopeConflictMessage };
  const error = input.failureSummary ?? input.runtimePolicyError ?? input.historyError?.message;
  if (error) return { error };
  const message = input.historyMessages?.findLast(
    (entry) => entry.role !== "system" && entry.model?.modelId,
  );
  if (message && message.role !== "system" && message.model) return { model: message.model };
  if (input.readinessState === "blocked") return { error: input.readinessMessage };
  const loading =
    input.storedHistoryLoadState !== null
      ? input.storedHistoryLoadState === "loading" ||
        input.storedHistoryLoadState === "not_requested"
      : input.historyPending;
  return { loading };
}

/** Share the child tab's history read without building the transcript or loading skills. */
export function useSubagentModel(target: AgentSessionTranscriptTarget) {
  const liveSession = useAgentSession(target);
  const workspaceId = target.sessionScope?.workspaceId ?? null;
  const readiness = useRuntimeReadiness({
    runnerId: target.runnerId,
    hasWorkspace: workspaceId !== null,
    runtimeTarget: runtimeReadinessTargetForRuntime(target.runtimeKind, target.runtimeProfileId),
  });
  const model = childModel(liveSession);
  const failure = liveSession?.historyLoadFailure;
  const { usePagedHistory, historyQuery, pagedHistoryQuery, scopeResult, runtimePolicyError } =
    useRuntimeTranscriptQueries({
      isOpen: !model && !failure,
      workspaceId,
      target,
      liveSession,
      runtimeReadinessState: readiness.state,
    });
  return resolveSubagentModelResult({
    model,
    failureSummary: failure?.summary,
    runtimePolicyError,
    scopeConflictMessage: scopeResult.kind === "conflict" ? scopeResult.message : null,
    storedHistoryLoadState:
      scopeResult.kind === "conflict"
        ? null
        : (scopeResult.storedSession?.historyLoadState ?? null),
    readinessState: readiness.state,
    readinessMessage: readiness.message,
    historyMessages: usePagedHistory ? pagedHistoryQuery.messages : historyQuery.data,
    historyError: usePagedHistory ? pagedHistoryQuery.initialError : historyQuery.error,
    historyPending: usePagedHistory
      ? pagedHistoryQuery.messages === undefined
      : historyQuery.isPending,
  });
}

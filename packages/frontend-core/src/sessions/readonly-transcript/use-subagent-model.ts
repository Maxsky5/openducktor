import type { AgentModelSelection } from "@openducktor/core";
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
  if (model) return { model };
  if (scopeResult.kind === "conflict") return { error: scopeResult.message };
  const history = usePagedHistory
    ? {
        messages: pagedHistoryQuery.messages,
        error: pagedHistoryQuery.initialError,
        pending: pagedHistoryQuery.messages === undefined,
      }
    : { messages: historyQuery.data, error: historyQuery.error, pending: historyQuery.isPending };
  const error = failure?.summary ?? runtimePolicyError ?? history.error?.message;
  if (error) return { error };
  const message = history.messages?.findLast(
    (entry) => entry.role !== "system" && entry.model?.modelId,
  );
  if (message && message.role !== "system" && message.model) return { model: message.model };
  if (readiness.state === "blocked") return { error: readiness.message };
  const loadState = scopeResult.storedSession?.historyLoadState;
  return {
    loading: loadState ? loadState === "loading" || loadState === "not_requested" : history.pending,
  };
}

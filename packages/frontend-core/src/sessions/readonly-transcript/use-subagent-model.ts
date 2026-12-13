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
    hasWorkspace: workspaceId !== null,
    runtimeTarget: runtimeReadinessTargetForRuntime(target.runtimeKind, target.runtimeProfileId),
  });
  const model = childModel(liveSession);
  const failure = liveSession?.historyLoadFailure;
  const { historyQuery, scopeResult, runtimePolicyError } = useRuntimeTranscriptQueries({
    isOpen: !model && !failure,
    workspaceId,
    target,
    liveSession,
    runtimeReadinessState: readiness.state,
  });
  if (model) return { model };
  if (scopeResult.kind === "conflict") return { error: scopeResult.message };
  const error = failure?.summary ?? runtimePolicyError ?? historyQuery.error?.message;
  if (error) return { error };
  const message = historyQuery.data?.findLast(
    (entry) => entry.role !== "system" && entry.model?.modelId,
  );
  if (message && message.role !== "system") return { model: message.model };
  if (readiness.state === "blocked") return { error: readiness.message };
  const stored = scopeResult.storedSession;
  return {
    loading: stored
      ? stored.historyLoadState === "loading" || stored.historyLoadState === "not_requested"
      : historyQuery.isPending,
  };
}

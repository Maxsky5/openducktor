import type { AgentSessionForkPoint } from "@openducktor/contracts";
import type { AgentChatMessage, AgentSessionState } from "../../../types/agent-orchestrator";

type AssistantMessageMetaInput = {
  role: string | null;
  model?: AgentSessionState["selectedModel"] | undefined;
  isFinal: boolean;
  forkPoint?: AgentSessionForkPoint | undefined;
  durationMs?: number | undefined;
  generationTokensPerSecond?: number | undefined;
  totalTokens?: number | undefined;
  contextWindow?: number | undefined;
};

export const createAssistantMessageMeta = ({
  role,
  model,
  isFinal,
  forkPoint,
  durationMs,
  generationTokensPerSecond,
  totalTokens,
  contextWindow,
}: AssistantMessageMetaInput): Extract<
  NonNullable<AgentChatMessage["meta"]>,
  { kind: "assistant" }
> => {
  const meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "assistant" }> = {
    kind: "assistant",
    isFinal,
  };
  if (isFinal && forkPoint) {
    meta.forkPoint = forkPoint;
  }
  if (isFinal && generationTokensPerSecond !== undefined) {
    meta.generationTokensPerSecond = generationTokensPerSecond;
  }
  if (role) {
    meta.agentRole = role;
  }
  if (model?.providerId) {
    meta.providerId = model.providerId;
  }
  if (model?.modelId) {
    meta.modelId = model.modelId;
  }
  if (model?.variant) {
    meta.variant = model.variant;
  }
  if (model?.profileId) {
    meta.profileId = model.profileId;
  }
  if (durationMs !== undefined) {
    meta.durationMs = durationMs;
  }
  if (totalTokens !== undefined && totalTokens > 0) {
    meta.totalTokens = totalTokens;
  }
  if (contextWindow !== undefined && contextWindow > 0) {
    meta.contextWindow = contextWindow;
  }
  return meta;
};

export const toAssistantMessageMeta = (
  session: AgentSessionState,
  durationMs?: number,
  totalTokens?: number,
  model?: AgentSessionState["selectedModel"],
  forkPoint?: AgentSessionForkPoint,
): Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "assistant" }> => {
  return createAssistantMessageMeta({
    role: session.sessionAssociation.kind === "workflow" ? session.sessionAssociation.role : null,
    isFinal: true,
    model,
    durationMs,
    totalTokens,
    forkPoint,
  });
};

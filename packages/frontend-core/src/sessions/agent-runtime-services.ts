import { generatedImageMetadataSessionKey } from "../queries/agent-generated-image-metadata";
import type { AgentSessionLiveRef, AgentSessionResumeFailureReason } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type { AcceptedAgentInput, AgentEnginePort } from "@openducktor/core";
import { agentSessionRefsEqual } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import {
  createHostRuntimeCatalogOperations,
  type RuntimeCatalogOperations,
} from "../runtime/runtime-catalog-operations";

type AgentRuntimeServices = {
  agentEngine: AgentEnginePort;
  runtimeCatalogOperations: RuntimeCatalogOperations;
};

export const createAgentRuntimeServices = (
  hostClient: HostClient,
  queryClient: QueryClient,
): AgentRuntimeServices => {
  return {
    agentEngine: createAgentEngine(hostClient, queryClient),
    runtimeCatalogOperations: createHostRuntimeCatalogOperations(hostClient),
  };
};

const createAgentEngine = (hostClient: HostClient, queryClient: QueryClient): AgentEnginePort => {
  return {
    describeGeneratedImages: (input) => hostClient.agentSessionDescribeGeneratedImages(input),
    beginGeneratedImageBatch: (input) => hostClient.agentSessionBeginGeneratedImageBatch(input),
    releaseGeneratedImageBatch: (input) => hostClient.agentSessionReleaseGeneratedImageBatch(input),
    readGeneratedImage: (input) => hostClient.agentSessionReadGeneratedImage(input),
    continueInterruptedTurn: (input) =>
      hostClient.agentSessionControlResume({ ...input, resumeMode: "continue_interrupted_turn" }),
    cancelUsageLimitAutoResume: (input) => hostClient.agentSessionUsageLimitAutoResumeCancel(input),
    loadSessionHistory: async (input) => {
      const history = await hostClient.agentRuntimeLoadSessionHistory(input);
      const filters = { queryKey: generatedImageMetadataSessionKey(input) };
      void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters));
      return history;
    },
    loadSessionSubagentHistory: (input) => hostClient.agentRuntimeLoadSessionSubagentHistory(input),
    loadSessionHistoryPage: async (input) => {
      const page = await hostClient.agentRuntimeLoadSessionHistoryPage(input);
      if (input.beforeMessageId === undefined) {
        const filters = { queryKey: generatedImageMetadataSessionKey(input) };
        void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters));
      }
      return page;
    },
    loadSessionToolPart: (input) => hostClient.agentRuntimeLoadSessionToolPart(input),
    loadSessionTodos: (input) => hostClient.agentRuntimeLoadSessionTodos(input),
    updateSessionModel: (input) => hostClient.agentSessionControlUpdateModel(input),
    submitUserMessage: (input) => hostClient.agentSessionMessageSubmit(input),
    manageMessageQueue: (input) => hostClient.agentSessionMessageQueueManage(input),
    stopSession: (input) => hostClient.agentSessionControlStop(input),
  };
};

export type AgentSessionResumeFailureNotice = {
  readonly reason: AgentSessionResumeFailureReason;
  readonly text: string;
};

/**
 * Turns a typed resume failure into the reason and the text the chat shows beside Resume.
 * The host message names the cause, and the next action names the fix.
 */
export const getAgentSessionResumeFailureNotice = (
  error: HostInvokeError,
): AgentSessionResumeFailureNotice | null => {
  if (error.failure?.kind !== "agent_session_resume") {
    return null;
  }
  const { message, nextAction, reason } = error.failure.agentSessionResumeFailure;
  return { reason, text: `${message} ${nextAction}` };
};

export const getAcceptedMessageAfterSendFailure = (
  error: HostInvokeError,
  sessionRef: AgentSessionLiveRef,
): AcceptedAgentInput | null => {
  if (
    error.failure?.kind === "session_operation" &&
    agentSessionRefsEqual(error.failure.observation.ref, sessionRef)
  ) {
    return error.failure.observation.acceptedInput ?? null;
  }
  if (
    error.failure?.kind === "agent_session_command_accepted" &&
    agentSessionRefsEqual(error.failure.sessionRef, sessionRef)
  )
    return error.failure.acceptedCommand;
  if (
    error.failure?.kind !== "agent_session_message_accepted" ||
    !agentSessionRefsEqual(error.failure.sessionRef, sessionRef)
  ) {
    return null;
  }
  return error.failure.acceptedMessage;
};

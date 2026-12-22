import { generatedImageMetadataSessionKey } from "../queries/agent-generated-image-metadata";
import type {
  AcceptedAgentInput as ContractsAcceptedAgentInput,
  AgentRepositorySessionStartInput,
  AgentSessionLiveRef,
  AgentSessionResumeFailureReason,
} from "@openducktor/contracts";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type {
  AcceptedAgentInput,
  AcceptedAgentUserMessage,
  AgentEnginePort,
  AgentRuntimeCatalog,
  AgentRuntimeCatalogRead,
  AgentRuntimeCatalogSurface,
  AgentRuntimeCatalogSurfaceRead,
} from "@openducktor/core";
import { agentSessionRefsEqual } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { validateRuntimeDefinitionForOpenDucktor } from "../lib/agent-runtime";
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
  const runtimeDefinitions = Object.values(RUNTIME_DESCRIPTORS_BY_KIND);
  for (const definition of runtimeDefinitions) {
    const validationErrors = validateRuntimeDefinitionForOpenDucktor(definition);
    if (validationErrors.length > 0) {
      throw new Error(
        `Runtime '${definition.kind}' is incompatible with OpenDucktor: ${validationErrors.join("; ")}`,
      );
    }
  }
  return {
    agentEngine: createAgentEngine(hostClient, queryClient),
    runtimeCatalogOperations: createHostRuntimeCatalogOperations(hostClient),
  };
};

const toSurfaceRead = <Catalog>(
  surface: AgentRuntimeCatalogSurface<Catalog> | undefined,
): AgentRuntimeCatalogSurfaceRead<Catalog> | undefined => {
  if (surface === undefined) {
    return undefined;
  }
  if (surface.status === "available") {
    return { status: "available", catalog: surface.catalog };
  }
  return { status: "failed", cause: surface.message };
};

const toCatalogRead = (catalog: AgentRuntimeCatalog): AgentRuntimeCatalogRead => {
  const read: AgentRuntimeCatalogRead = {};
  if (catalog.runtime !== undefined) {
    read.runtime = catalog.runtime;
  }
  const models = toSurfaceRead(catalog.models);
  if (models !== undefined) {
    read.models = models;
  }
  const slashCommands = toSurfaceRead(catalog.slashCommands);
  if (slashCommands !== undefined) {
    read.slashCommands = slashCommands;
  }
  const skills = toSurfaceRead(catalog.skills);
  if (skills !== undefined) {
    read.skills = skills;
  }
  const subagents = toSurfaceRead(catalog.subagents);
  if (subagents !== undefined) {
    read.subagents = subagents;
  }
  return read;
};

const createAgentEngine = (hostClient: HostClient, queryClient: QueryClient): AgentEnginePort => {
  return {
    describeGeneratedImages: (input) => hostClient.agentSessionDescribeGeneratedImages(input),
    beginGeneratedImageBatch: (input) => hostClient.agentSessionBeginGeneratedImageBatch(input),
    releaseGeneratedImageBatch: (input) => hostClient.agentSessionReleaseGeneratedImageBatch(input),
    readGeneratedImage: (input) => hostClient.agentSessionReadGeneratedImage(input),
    startSession: (input) => {
      if (input.sessionScope.kind === "workflow") {
        return Promise.reject(
          new Error("Workflow sessions must start through agentSessionWorkflowLaunch."),
        );
      }
      const startInput: AgentRepositorySessionStartInput = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: input.runtimeKind,
        workingDirectory: input.workingDirectory,
        sessionScope: input.sessionScope,
        systemPrompt: input.systemPrompt,
      };
      if (input.model) {
        startInput.model = input.model;
      }
      return hostClient.agentSessionControlStart(startInput);
    },
    resumeSession: (input) => hostClient.agentSessionControlResume(input),
    continueInterruptedTurn: (input) =>
      hostClient.agentSessionControlResume({ ...input, resumeMode: "continue_interrupted_turn" }),
    releaseSession: (input) => hostClient.agentSessionControlRelease(input),
    cancelUsageLimitAutoResume: (input) => hostClient.agentSessionUsageLimitAutoResumeCancel(input),
    forkSession: (input) => hostClient.agentSessionControlFork(input),
    listRuntimeDefinitions: () => Object.values(RUNTIME_DESCRIPTORS_BY_KIND),
    loadRuntimeCatalog: async (input) =>
      toCatalogRead(await hostClient.agentRuntimeLoadCatalog(input)),
    searchFiles: (input) => hostClient.agentRuntimeSearchFiles(input),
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
    submitUserMessage: async (input) => {
      const result = await hostClient.agentSessionMessageSubmit(input);
      return result.kind === "accepted"
        ? { kind: "accepted", acceptedMessage: toAcceptedAgentUserMessage(result.acceptedMessage) }
        : result;
    },
    manageMessageQueue: async (input) => {
      const { queue, acceptedMessage } = await hostClient.agentSessionMessageQueueManage(input);
      return acceptedMessage
        ? { queue, acceptedMessage: toAcceptedAgentUserMessage(acceptedMessage) }
        : { queue };
    },
    stopSession: (input) => hostClient.agentSessionControlStop(input),
    loadSessionDiff: (input) => hostClient.agentRuntimeLoadSessionDiff(input),
    loadFileStatus: (input) => hostClient.agentRuntimeFileStatus(input),
  };
};

const toAcceptedAgentUserMessage = (event: ContractsAcceptedAgentInput): AcceptedAgentInput => {
  if (event.type === "command_accepted") return event;
  const { model, sessionRef, ...message } = event;
  const acceptedMessage: AcceptedAgentUserMessage = { ...message };
  if (sessionRef) {
    acceptedMessage.sessionRef = sessionRef;
  }
  if (model) {
    const acceptedModel: NonNullable<AcceptedAgentUserMessage["model"]> = {
      providerId: model.providerId,
      modelId: model.modelId,
    };
    if (model.runtimeKind !== undefined) {
      acceptedModel.runtimeKind = model.runtimeKind;
    }
    if (model.variant !== undefined) {
      acceptedModel.variant = model.variant;
    }
    if (model.profileId !== undefined) {
      acceptedModel.profileId = model.profileId;
    }
    if (model.speed !== undefined) {
      acceptedModel.speed = model.speed;
    }
    acceptedMessage.model = acceptedModel;
  }
  return acceptedMessage;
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
    const accepted = error.failure.observation.acceptedInput;
    return accepted?.type === "user_message"
      ? toAcceptedAgentUserMessage(accepted)
      : (accepted ?? null);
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
  return toAcceptedAgentUserMessage(error.failure.acceptedMessage);
};

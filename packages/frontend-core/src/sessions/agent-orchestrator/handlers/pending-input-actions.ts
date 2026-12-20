import type { RuntimeApprovalReplyOutcome } from "@openducktor/contracts";
import type { AgentSessionScope } from "@openducktor/core";
import { HostInvokeError, type HostClient } from "@openducktor/host-client";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import { errorMessage } from "../../../lib/errors";
import { resolveAgentPendingInputParticipants } from "../../agent-session-pending-input-participants";
import { getAcceptedMessageAfterSendFailure } from "../../agent-runtime-services";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionIdentity,
  AgentSessionState,
} from "../../../types/agent-orchestrator";
import type { UpdateSession } from "../events/session-event-types";
import { type ReadSessionSnapshot, requireWorkspaceId } from "../support/session-invariants";
import type { SessionTurnMetadata } from "../support/session-turn-metadata";
import { appendSendFailureNotice, upsertAcceptedUserMessage } from "./send-agent-message";

export type PendingInputActionDependencies = {
  workspaceId: string | null;
  liveSessionHost: Pick<
    HostClient,
    | "agentSessionLiveReplyApproval"
    | "agentSessionLiveReplyQuestion"
    | "agentSessionLiveAllowDeniedAction"
  >;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
  closeBackgroundQuestions: (session: AgentSessionIdentity, requestIds: readonly string[]) => void;
  turnMetadata: SessionTurnMetadata;
  recordTurnUserMessageTimestamp: (
    sessionKey: string,
    timestamp: string | number,
  ) => number | undefined;
  readTurnUserMessageStartedAtMs: (sessionKey: string) => number | undefined;
};

const markTurnUserAnchorIfMissing = (
  dependencies: Pick<
    PendingInputActionDependencies,
    "recordTurnUserMessageTimestamp" | "readTurnUserMessageStartedAtMs" | "turnMetadata"
  >,
  session: AgentSessionIdentity,
  selectedModel: AgentSessionState["selectedModel"],
): void => {
  const sessionKey = agentSessionIdentityKey(session);
  if (dependencies.readTurnUserMessageStartedAtMs(sessionKey) === undefined) {
    dependencies.recordTurnUserMessageTimestamp(sessionKey, Date.now());
  }
  dependencies.turnMetadata.recordModel(sessionKey, selectedModel);
};

const preparePendingInputReply = ({
  dependencies,
  currentSession,
  request,
}: {
  dependencies: PendingInputActionDependencies;
  currentSession: AgentSessionIdentity;
  request: AgentApprovalRequest | AgentQuestionRequest;
}) => {
  const participants = resolveAgentPendingInputParticipants(currentSession, request);
  const { responseSession } = participants;
  const responseState = dependencies.readSessionSnapshot(responseSession);
  if (!responseState && !request.responseSession) {
    throw new Error(
      `Cannot reply to pending input for session '${responseSession.externalSessionId}' because its repository context is unavailable.`,
    );
  }

  if (responseState) {
    markTurnUserAnchorIfMissing(dependencies, responseSession, responseState.selectedModel);
  }
  return participants;
};

export const createPendingInputActions = (dependencies: PendingInputActionDependencies) => {
  const replyAgentApproval = async (
    identity: AgentSessionIdentity,
    request: AgentApprovalRequest,
    outcome: RuntimeApprovalReplyOutcome,
    message?: string,
  ): Promise<void> => {
    const { responseSession } = preparePendingInputReply({
      dependencies,
      currentSession: identity,
      request,
    });
    const input: Parameters<typeof dependencies.liveSessionHost.agentSessionLiveReplyApproval>[0] =
      {
        runnerId: responseSession.runnerId,
        workspaceId: requireWorkspaceId(dependencies.workspaceId),
        externalSessionId: responseSession.externalSessionId,
        runtimeKind: responseSession.runtimeKind,
        workingDirectory: responseSession.workingDirectory,
        requestId: request.requestId,
        outcome,
      };
    if (message) {
      input.message = message;
    }
    await dependencies.liveSessionHost.agentSessionLiveReplyApproval(input);
  };

  const answerAgentQuestion = async (
    identity: AgentSessionIdentity,
    request: AgentQuestionRequest,
    answers: string[][],
    sessionScope?: AgentSessionScope,
  ): Promise<void> => {
    const { responseSession } = preparePendingInputReply({
      dependencies,
      currentSession: identity,
      request,
    });
    const input: Parameters<typeof dependencies.liveSessionHost.agentSessionLiveReplyQuestion>[0] =
      {
        runnerId: responseSession.runnerId,
        workspaceId: requireWorkspaceId(dependencies.workspaceId),
        externalSessionId: responseSession.externalSessionId,
        runtimeKind: responseSession.runtimeKind,
        workingDirectory: responseSession.workingDirectory,
        requestId: request.requestId,
        answers,
      };
    if (request.requestInstanceId && dependencies.readSessionSnapshot(responseSession)?.delegated)
      input.requestInstanceId = request.requestInstanceId;
    if (request.blocking !== undefined) input.blocking = request.blocking;
    if (sessionScope !== undefined) input.sessionScope = sessionScope;
    let handledRequestIds: readonly string[] = [request.requestId];
    try {
      await dependencies.liveSessionHost.agentSessionLiveReplyQuestion(input);
    } catch (error) {
      const workspaceId = requireWorkspaceId(dependencies.workspaceId);
      const acceptedMessage =
        error instanceof HostInvokeError
          ? getAcceptedMessageAfterSendFailure(error, { ...responseSession, workspaceId })
          : null;
      if (!acceptedMessage) throw error;

      handledRequestIds =
        (acceptedMessage.type === "user_message"
          ? acceptedMessage.resolvedQuestionRequestIds
          : undefined) ?? handledRequestIds;
      upsertAcceptedUserMessage(
        responseSession,
        acceptedMessage,
        handledRequestIds,
        dependencies.updateSession,
      );
      appendSendFailureNotice(
        responseSession,
        `${errorMessage(error)} Reload the session to sync the transcript.`,
        dependencies.updateSession,
        false,
      );
    }
    if (request.blocking === false) {
      dependencies.closeBackgroundQuestions(responseSession, handledRequestIds);
    }
  };

  /** Allows one call that a policy denied in the transcript of this session. */
  const allowDeniedAction = async (
    identity: AgentSessionIdentity,
    callId: string,
  ): Promise<void> => {
    await dependencies.liveSessionHost.agentSessionLiveAllowDeniedAction({
      runnerId: identity.runnerId,
      workspaceId: requireWorkspaceId(dependencies.workspaceId),
      externalSessionId: identity.externalSessionId,
      runtimeKind: identity.runtimeKind,
      workingDirectory: identity.workingDirectory,
      callId,
    });
  };

  return {
    replyAgentApproval,
    answerAgentQuestion,
    allowDeniedAction,
  };
};

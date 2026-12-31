import { replaceEqualDeep } from "@tanstack/react-query";
import type { ClientFeedback } from "../../../platform/client-feedback";
import {
  type AcceptedAgentInput,
  type AgentEnginePort,
  type AgentUserMessagePart,
  classifySystemSlashCommandInvocation,
  goalCommandStartsWork,
  describeAgentSessionScope,
  hasMeaningfulAgentUserMessageParts,
  normalizeAgentUserMessageParts,
  resolveAgentSessionAssociationTransition,
} from "@openducktor/core";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import { isAgentSessionBlockedOnInput } from "../../../lib/agent-session-waiting-input";
import { isAgentSessionForegroundActive } from "../../../lib/agent-session-activity-state";
import { errorMessage } from "../../../lib/errors";
import { getAcceptedMessageAfterSendFailure } from "../../agent-runtime-services";
import type { AgentMessageSubmitInput } from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import type { AgentMessageQueuesStore } from "../../agent-message-queues-store";
import type { AgentSessionsStore } from "../../agent-sessions-store";
import type {
  AgentChatMessage,
  AgentMessageSendOptions,
  AgentMessageSendReceipt,
  AgentSessionIdentity,
  AgentSessionState,
} from "../../../types/agent-orchestrator";
import type { UpdateSession } from "../events/session-event-types";
import { now } from "../support/core";
import { closeBackgroundQuestions } from "../support/background-questions";
import {
  appendSessionMessage,
  hasReportedSend,
  markSentUserMessage,
  settleSentUserMessage,
  upsertUserSessionMessage,
} from "../support/messages";
import { buildPendingUserMessage } from "../support/pending-user-message";
import {
  type ReadSessionSnapshot,
  requireLoadedSession,
  requireWorkspaceId,
} from "../support/session-invariants";
import { removeRunningSessionCompactionNotices } from "../support/session-notice-messages";
import { toBoundRuntimeSessionRef } from "../support/session-runtime-ref";
import type { WaitingSends } from "../support/waiting-sends";
import type { SessionTurnMetadata } from "../support/session-turn-metadata";
import { toUserChatMessage } from "../support/user-message-event";

const BLOCKED_ON_INPUT_MESSAGE =
  "Cannot send a message while the session is waiting for a blocking request. Answer or reject the blocking request first.";

const withSendScope = (
  session: AgentSessionState,
  sessionScope: AgentMessageSendOptions["sessionScope"],
): AgentSessionState => {
  if (!sessionScope) {
    return session;
  }
  const transition = resolveAgentSessionAssociationTransition(
    session.sessionAssociation,
    sessionScope,
  );
  if (transition.kind === "conflict") {
    throw new Error(
      `Cannot send message for session '${session.externalSessionId}' because its registered ${describeAgentSessionScope(transition.previous)} does not match the requested ${describeAgentSessionScope(transition.incoming)}.`,
    );
  }
  return {
    ...session,
    sessionAssociation: replaceEqualDeep(session.sessionAssociation, transition.association),
  };
};

export type SendAgentMessageDependencies = {
  feedback: ClientFeedback;
  workspaceId: string | null;
  adapter: Pick<AgentEnginePort, "submitUserMessage">;
  messageQueues: Pick<AgentMessageQueuesStore, "apply" | "getQueue" | "showSent" | "settleSent">;
  readSessionSnapshot: ReadSessionSnapshot;
  updateSession: UpdateSession;
  turnMetadata: SessionTurnMetadata;
  clearSessionTurnState: (session: AgentSessionIdentity) => void;
  recordTurnUserMessageTimestamp: (
    sessionKey: string,
    timestamp: string | number,
  ) => number | undefined;
  waitingSends: Pick<WaitingSends, "add">;
  /** What the live stream reported for a send, also when its reply was lost. */
  readSubmissionOutcome: AgentSessionsStore["getSubmissionOutcome"];
  /** Waits for the model changes of the session, so the message runs with the shown model. */
  settleModelUpdates: (session: AgentSessionIdentity) => Promise<void>;
};

/** A session that waits for input has started, so it leaves its starting state. */
const settleStartingSession = (
  session: AgentSessionState,
  { updateSession }: Pick<SendAgentMessageDependencies, "updateSession">,
): void => {
  if (session.status !== "starting") return;
  updateSession(session, (current) =>
    current.status === "starting" && current.executionEpisodeId === session.executionEpisodeId
      ? { ...current, status: "idle", runtimeStatusMessage: null }
      : current,
  );
};

export const appendSendFailureNotice = (
  session: AgentSessionIdentity,
  message: string,
  updateSession: UpdateSession,
  removeRunningCompactionNotice: boolean,
  unresolvedSubmissionId?: string,
): void => {
  const meta: Extract<
    NonNullable<AgentChatMessage["meta"]>,
    { kind: "session_notice"; reason: "session_error" }
  > = {
    kind: "session_notice",
    tone: "error",
    reason: "session_error",
    title: "Error",
  };
  if (unresolvedSubmissionId) meta.unresolvedSubmissionId = unresolvedSubmissionId;
  updateSession(session, (current) => ({
    ...current,
    messages: appendSessionMessage(
      {
        externalSessionId: current.externalSessionId,
        messages: removeRunningCompactionNotice
          ? removeRunningSessionCompactionNotices(current.messages)
          : current.messages,
      },
      {
        id: crypto.randomUUID(),
        role: "system",
        content: message,
        timestamp: now(),
        meta,
      },
    ),
  }));
};

/** Returns the same session when it already shows the accepted message, as after its live event. */
const withAcceptedUserMessage = (
  current: AgentSessionState,
  accepted: AcceptedAgentInput,
  resolvedQuestionRequestIds: readonly string[] = [],
): AgentSessionState => {
  if (accepted.type === "command_accepted") return current;
  const messages = upsertUserSessionMessage(current, toUserChatMessage(accepted));
  const handledRequestIds = accepted.resolvedQuestionRequestIds ?? resolvedQuestionRequestIds;
  if (messages === current.messages && handledRequestIds.length === 0) return current;
  return { ...current, ...closeBackgroundQuestions(current, handledRequestIds), messages };
};

export const upsertAcceptedUserMessage = (
  session: AgentSessionIdentity,
  accepted: AcceptedAgentInput,
  updateSession: UpdateSession,
  resolvedQuestionRequestIds?: readonly string[],
): void => {
  updateSession(session, (current) =>
    withAcceptedUserMessage(current, accepted, resolvedQuestionRequestIds),
  );
};

/** What the chat shows for a send before the host answers. */
type ShownSend = {
  submissionId: string;
  /** The session shows as running for this send, and its earlier state comes back without a turn. */
  startsTurn: boolean;
  /** The message shows in the queue and not in the transcript. */
  waitsInQueue: boolean;
  /** Ends the wait for the host. The session keeps the activity that the host reports. */
  acknowledge: (current: AgentSessionState) => AgentSessionState;
  /** Undoes everything that the chat shows for a send that started no turn. */
  withdraw: () => void;
  /** Keeps a message in the transcript when nobody knows if the host has it. */
  keepUncertain: () => void;
};

/**
 * Shows a send in one store update, before any request: the message in the transcript or in the
 * queue, and an idle session as running. The host decides where the message goes, and its answer
 * corrects a wrong guess.
 */
const showSend = (
  dependencies: SendAgentMessageDependencies,
  session: AgentSessionState,
  parts: AgentUserMessagePart[],
  options: AgentMessageSendOptions | undefined,
): ShownSend => {
  const { messageQueues, updateSession } = dependencies;
  const submissionId = crypto.randomUUID();
  const invocation = classifySystemSlashCommandInvocation(parts);
  const isSteer = options?.mode === "steer";
  const isRunning = session.status === "running" && isAgentSessionForegroundActive(session);
  const target = toSendTarget(dependencies, session, options);
  const waitsInQueue =
    !isSteer && (isRunning || (messageQueues.getQueue(target)?.entries.length ?? 0) > 0);
  // `/goal pause` and `/goal clear` start no work, so the session does not show as running.
  const startsNoWork = invocation.kind === "goal" && !goalCommandStartsWork(invocation.command);
  const startsTurn = !isRunning && !waitsInQueue && !startsNoWork;
  const startedAt = startsTurn ? Date.now() : undefined;
  // The runtime reports a system command in its own way, such as a compaction notice.
  const showsMessage = invocation.kind === "not_system";
  if (showsMessage && waitsInQueue) messageQueues.showSent(target, { submissionId, parts });
  const row = showsMessage
    ? buildPendingUserMessage({
        submissionId,
        parts,
        model: session.selectedModel,
        isSteer: isSteer && isRunning,
      })
    : null;
  if (startedAt !== undefined)
    dependencies.recordTurnUserMessageTimestamp(agentSessionIdentityKey(session), startedAt);
  updateSession(session, (current) => {
    const next = { ...current };
    // The send that shows the session as running keeps this field until the host answers it.
    if (startsTurn || current.pendingSubmissionId === undefined)
      next.pendingSubmissionId = submissionId;
    if (row && !waitsInQueue) next.messages = appendSessionMessage(current, row);
    if (startedAt === undefined) return next;
    return {
      ...next,
      status: "running",
      runtimeStatusMessage: null,
      pendingUserMessageStartedAt: startedAt,
      // A runtime can report the new turn before the message, so the send names the turn before it.
      awaitedTurnAfterEpisodeId: current.executionEpisodeId,
      // The turn is in the foreground until the host reports it, also after the host accepts.
      foregroundTurnActive: current.foregroundTurnActive === undefined ? undefined : true,
    };
  });
  /** True while no live report, stop, or newer turn replaced the running state of this send. */
  const showsOwnTurn = (current: AgentSessionState): boolean =>
    startedAt !== undefined &&
    current.pendingUserMessageStartedAt === startedAt &&
    current.executionEpisodeId === session.executionEpisodeId;
  const acknowledge: ShownSend["acknowledge"] = (current) => {
    const isPending = current.pendingSubmissionId === submissionId;
    const isOwnStart = startedAt !== undefined && current.pendingUserMessageStartedAt === startedAt;
    if (!isPending && !isOwnStart) return current;
    return {
      ...current,
      ...(isPending && { pendingSubmissionId: undefined }),
      ...(isOwnStart && { pendingUserMessageStartedAt: undefined }),
    };
  };
  const withdraw = (): void => {
    messageQueues.settleSent(submissionId);
    let endedOwnTurn = false;
    updateSession(session, (current) => {
      const messages = settleSentUserMessage(current, submissionId, null);
      const acknowledged = acknowledge(current);
      const next = messages === current.messages ? acknowledged : { ...acknowledged, messages };
      if (!showsOwnTurn(current)) return next;
      endedOwnTurn = true;
      return {
        ...next,
        status: session.status === "starting" ? "idle" : session.status,
        runtimeStatusMessage: null,
        awaitedTurnAfterEpisodeId: session.awaitedTurnAfterEpisodeId,
        foregroundTurnActive: session.foregroundTurnActive,
      };
    });
    if (endedOwnTurn) dependencies.clearSessionTurnState(session);
  };
  const keepUncertain = (): void => {
    messageQueues.settleSent(submissionId);
    if (!row) return;
    updateSession(session, (current) => {
      const shown = waitsInQueue
        ? { ...current, messages: appendSessionMessage(current, row) }
        : current;
      const next = { ...shown, messages: markSentUserMessage(shown, submissionId, "uncertain") };
      // Nobody knows if the host starts a turn, so the chat waits for none.
      return showsOwnTurn(current)
        ? { ...next, awaitedTurnAfterEpisodeId: session.awaitedTurnAfterEpisodeId }
        : next;
    });
  };
  return { submissionId, startsTurn, waitsInQueue, acknowledge, withdraw, keepUncertain };
};

const toSendTarget = (
  { workspaceId }: Pick<SendAgentMessageDependencies, "workspaceId">,
  session: AgentSessionState,
  options: AgentMessageSendOptions | undefined,
) =>
  toBoundRuntimeSessionRef(
    requireWorkspaceId(workspaceId),
    withSendScope(session, options?.sessionScope),
    "send message",
  );

export const createSendAgentMessage = (dependencies: SendAgentMessageDependencies) => {
  return async (
    identity: AgentSessionIdentity,
    parts: AgentUserMessagePart[],
    options?: AgentMessageSendOptions,
  ): Promise<AgentMessageSendReceipt | null> => {
    const normalize = (value: AgentUserMessagePart[]) =>
      normalizeAgentUserMessageParts(value, {
        preserveTextWhitespace: options?.preserveTextWhitespace ?? false,
      });
    const shownParts = normalize(parts);
    if (!hasMeaningfulAgentUserMessageParts(shownParts)) {
      return null;
    }
    const session = requireLoadedSession(dependencies.readSessionSnapshot, identity);
    // A send that the chat refuses at once shows nothing.
    options?.assertCanSubmit?.(session);
    if (isAgentSessionBlockedOnInput(session)) {
      settleStartingSession(session, dependencies);
      throw new Error(BLOCKED_ON_INPUT_MESSAGE);
    }
    const shown = showSend(dependencies, session, shownParts, options);
    const canceled = Promise.withResolvers<null>();
    const waiting = dependencies.waitingSends.add(session, {
      isDirect: !shown.waitsInQueue,
      cancel: () => {
        shown.withdraw();
        canceled.resolve(null);
      },
    });
    /** The parts for the host, once the files uploaded and the earlier messages left. */
    const prepare = async (): Promise<AgentUserMessagePart[] | null> => {
      const [preparedParts] = await Promise.all([
        options?.prepareParts ? options.prepareParts() : shownParts,
        dependencies.settleModelUpdates(identity),
      ]);
      await waiting.earlier;
      return preparedParts && normalize(preparedParts);
    };
    try {
      const deliveredParts = await Promise.race([prepare(), canceled.promise]);
      if (!deliveredParts || !hasMeaningfulAgentUserMessageParts(deliveredParts)) {
        shown.withdraw();
        return null;
      }
      // The message runs with the model of its send. A later change waits until the message left.
      const readySession: AgentSessionState = {
        ...requireLoadedSession(dependencies.readSessionSnapshot, identity),
        selectedModel: session.selectedModel,
      };
      options?.assertCanSubmit?.(readySession);
      if (isAgentSessionBlockedOnInput(readySession)) throw new Error(BLOCKED_ON_INPUT_MESSAGE);
      if (shown.startsTurn)
        dependencies.turnMetadata.recordModel(
          agentSessionIdentityKey(readySession),
          readySession.selectedModel,
        );
      const submitInput: AgentMessageSubmitInput = {
        ...toSendTarget(dependencies, readySession, options),
        submissionId: shown.submissionId,
        mode: options?.mode ?? "default",
        parts: deliveredParts,
      };
      const delivery = deliver(dependencies, readySession, submitInput, shown);
      waiting.leave();
      return await delivery;
    } catch (error) {
      // A withdrawn send changes nothing the second time.
      shown.withdraw();
      throw error;
    } finally {
      waiting.leave();
    }
  };
};

/** Submits a shown send and settles what the chat shows with the answer of the host. */
const deliver = async (
  dependencies: SendAgentMessageDependencies,
  session: AgentSessionState,
  submitInput: AgentMessageSubmitInput,
  shown: ShownSend,
): Promise<AgentMessageSendReceipt> => {
  const { messageQueues, updateSession } = dependencies;
  const { submissionId } = shown;
  const identity = toAgentSessionIdentity(session);
  const isManualCompactionSend =
    classifySystemSlashCommandInvocation(submitInput.parts).kind === "manual_session_compaction";
  /** The host started a turn or steered with the message, so it leaves the queue. */
  const confirm = (
    showAnswer: (current: AgentSessionState) => AgentSessionState = (current) => current,
  ): void => {
    messageQueues.settleSent(submissionId);
    updateSession(session, (current) => showAnswer(shown.acknowledge(current)));
  };
  const confirmMessage = (message: AcceptedAgentInput): void =>
    confirm((current) =>
      isManualCompactionSend ? current : withAcceptedUserMessage(current, message),
    );
  const confirmMessageId = (messageId: string): void =>
    confirm((current) => {
      const messages = settleSentUserMessage(current, submissionId, messageId);
      return messages === current.messages ? current : { ...current, messages };
    });
  const acknowledgedReceipt = (
    postAcceptanceFailure: string | null = null,
  ): AgentMessageSendReceipt => ({
    outcome: "acknowledged",
    recipient: identity,
    submissionId,
    postAcceptanceFailure,
  });

  /** The receipt of a send without an answer, when the live stream already settled it. */
  const settleFromLiveStream = (): AgentMessageSendReceipt | null => {
    const current = dependencies.readSessionSnapshot(identity);
    const outcome = dependencies.readSubmissionOutcome(identity, submissionId);
    if (outcome === "accepted" || (current && hasReportedSend(current, submissionId))) {
      confirm();
      return acknowledgedReceipt();
    }
    if (outcome !== "queued") return null;
    shown.withdraw();
    return { outcome: "queued", recipient: identity };
  };

  let acceptedMessage: AcceptedAgentInput | null = null;
  try {
    const result = await dependencies.adapter.submitUserMessage(submitInput);
    if (result.kind === "acknowledged") {
      if (result.outcome === "uncertain") {
        const settled = settleFromLiveStream();
        if (settled) return settled;
        shown.keepUncertain();
        return { outcome: "uncertain", recipient: identity, submissionId };
      }
      if (result.outcome === "queued") {
        shown.withdraw();
        return { outcome: "queued", recipient: identity };
      }
      const { acknowledgement } = result;
      if (acknowledgement?.kind === "message") confirmMessageId(acknowledgement.messageId);
      else confirm();
      return acknowledgedReceipt();
    }
    if (result.kind === "queued") {
      // The message waits in the queue, so the current turn and transcript stay unchanged.
      messageQueues.apply(result.queue);
      shown.withdraw();
      return { outcome: "queued", recipient: identity };
    }
    acceptedMessage = result.acceptedMessage;
    confirmMessage(acceptedMessage);
    return {
      outcome: "accepted",
      recipient: identity,
      acceptedMessage,
      postAcceptanceFailure: null,
    };
  } catch (error) {
    const failure = error instanceof HostInvokeError ? error.failure : undefined;
    const operation = failure?.kind === "session_operation" ? failure.observation : undefined;
    const reportFailure = (message: string, removeCompaction = false) => {
      // The live store owns the host notice, whether it arrives before or after this reply.
      if (
        operation?.kind === "submission" &&
        operation.submissionId === submissionId &&
        operation.failure
      ) {
        if (removeCompaction)
          updateSession(session, (current) => ({
            ...current,
            messages: removeRunningSessionCompactionNotices(current.messages),
          }));
        return;
      }
      appendSendFailureNotice(session, message, updateSession, removeCompaction);
    };
    const sentMessage =
      acceptedMessage ??
      (error instanceof HostInvokeError
        ? getAcceptedMessageAfterSendFailure(error, submitInput)
        : null);
    if (sentMessage) {
      try {
        if (acceptedMessage) confirm();
        else confirmMessage(sentMessage);
        reportFailure(errorMessage(error));
      } catch (updateError) {
        console.error(updateError);
        dependencies.feedback.show("error", "Could not update session", {
          description: `The message is sent. ${errorMessage(error)}`,
        });
      }
      return {
        outcome: "accepted",
        recipient: identity,
        acceptedMessage: sentMessage,
        postAcceptanceFailure: errorMessage(error),
      };
    }
    if (operation?.nativeOutcome === "accepted") {
      confirm();
      reportFailure(errorMessage(error));
      return acknowledgedReceipt(errorMessage(error));
    }
    const confirmedRejection =
      failure?.kind === "workflow_intent_rejected" ||
      operation?.nativeOutcome === "not_issued" ||
      operation?.nativeOutcome === "refused";
    if (!confirmedRejection) {
      const settled = settleFromLiveStream();
      if (settled) return settled;
      shown.keepUncertain();
      appendSendFailureNotice(
        session,
        `The host response was lost or delivery remains uncertain. Inspect this submission before sending it again. ${errorMessage(error)}`,
        updateSession,
        false,
        submissionId,
      );
      return { outcome: "uncertain", recipient: identity, submissionId };
    }
    shown.withdraw();
    reportFailure(
      `Failed to send message: ${errorMessage(error)}`,
      isManualCompactionSend && shown.startsTurn,
    );
    throw error;
  }
};

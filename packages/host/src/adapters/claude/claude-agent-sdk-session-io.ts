import { AbortError, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AcceptedAgentUserMessage,
  type AgentModelSelection,
  type AgentWorkStartGuard,
  AgentSessionMessageRefusedError,
  AgentSessionTurnActiveError,
  classifySystemSlashCommandInvocation,
  type SendAgentUserMessageInput,
} from "@openducktor/core";
import { Cause, Effect, Exit, Fiber } from "effect";
import { errorMessage, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { beginClaudeManualCompaction } from "./claude-agent-sdk-compaction";
import { observeClaudeGoalFrame, rejectPendingClaudeGoalCommand } from "./claude-agent-sdk-goals";
import { isClaudeForegroundTurnActive } from "./claude-agent-sdk-activity";
import {
  flushClaudeLiveContextUsageRefresh,
  scheduleClaudeLiveContextUsageRefresh,
  shouldRefreshClaudeContextUsageForMessage,
} from "./claude-agent-sdk-context-usage";
import { isClaudeContinuationAdmission } from "./claude-agent-sdk-continuation-admission";
import { withClaudeNativeProcessDiagnostic } from "./claude-agent-sdk-native-process";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import { emitClaudePromptSuggestion } from "./claude-agent-sdk-prompt-suggestions";
import { publishClaudeBackgroundTasks } from "./claude-agent-sdk-background-task-list";
import { applyClaudeLifecycleEvent } from "./claude-agent-sdk-lifecycle";
import { readClaudeSdkMessageTimestamp } from "./claude-agent-sdk-message-timestamp";
import { isClaudeMessageUuid } from "./claude-agent-sdk-messages";
import {
  ClaudeSessionError,
  isClaudeSessionClosing,
  runAllSteps,
  toSessionError,
} from "./claude-agent-sdk-session-lifecycle";
import {
  assertClaudeSessionProfileUnchanged,
  toClaudeFlagSettings,
} from "./claude-agent-sdk-session-model";
import {
  prepareClaudeUserSubmission,
  toClaudeUserMessageEvent,
} from "./claude-agent-sdk-session-shape";
import { isClaudeSessionStopped } from "./claude-agent-sdk-session-store";
import { canStartUserTurn } from "./claude-agent-sdk-turn-policy";
import type {
  ClaudeAcceptedUserMessage,
  ClaudeAgentSdkEvent,
  ClaudeAgentSdkEventEmitter,
  ClaudeTranscriptLiveEvent,
  ClaudeSession,
  ClaudeSessionContext,
  ClaudeSessionStore,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import {
  applyClaudeUserMessageSignal,
  rejectPendingAdmissions,
  waitForUserMessageAdmission,
} from "./claude-agent-sdk-user-message-admission";
import { parseClaudePeerWakeUserMessage } from "./claude-agent-sdk-user-messages";
import { modelSelection } from "./claude-agent-sdk-utils";

export const applyClaudeSessionModel = async (
  session: ClaudeSession,
  model: AgentModelSelection | null | undefined,
  force = false,
  workStartGuard?: AgentWorkStartGuard,
  onWorkIssued?: () => void,
): Promise<void> => {
  assertAcceptingMessages(session);
  const nextModel = model ?? undefined;
  assertClaudeSessionProfileUnchanged(session, nextModel);

  const previousModel = session.model;
  const modelChanged = force || previousModel?.modelId !== nextModel?.modelId;
  const changed = {
    effort: force || previousModel?.variant !== nextModel?.variant,
    // An unknown native speed may come from user defaults, so set it explicitly.
    speed: force || previousModel === undefined || previousModel.speed !== nextModel?.speed,
  };
  const settingsChanged = changed.effort || changed.speed;
  // Build the settings before the query changes, so a bad effort or speed fails first.
  const nextSettings = toClaudeFlagSettings(nextModel, changed);
  try {
    if (modelChanged) {
      workStartGuard?.assertCurrent();
      const changing = session.query.setModel(nextModel?.modelId);
      onWorkIssued?.();
      await changing;
      assertAcceptingMessages(session);
    }
    if (settingsChanged) {
      workStartGuard?.assertCurrent();
      const changing = session.query.applyFlagSettings(nextSettings);
      onWorkIssued?.();
      await changing;
      assertAcceptingMessages(session);
    }
  } catch (cause) {
    if (isClaudeSessionStopped(session)) {
      throw cause;
    }
    const rollbackFailures: string[] = [];
    if (settingsChanged) {
      try {
        await session.query.applyFlagSettings(toClaudeFlagSettings(previousModel, changed));
      } catch (rollbackCause) {
        rollbackFailures.push(`settings: ${errorMessage(rollbackCause)}`);
      }
    }
    if (modelChanged) {
      try {
        await session.query.setModel(previousModel?.modelId);
      } catch (rollbackCause) {
        rollbackFailures.push(`model: ${errorMessage(rollbackCause)}`);
      }
    }
    if (rollbackFailures.length > 0) {
      throw new HostOperationError({
        operation: "claude.session.model.update",
        message: `Claude model update failed and rollback was incomplete: ${rollbackFailures.join(
          "; ",
        )}`,
        cause,
        details: {
          externalSessionId: session.externalSessionId,
          rollbackFailures,
        },
      });
    }
    throw cause;
  }
  session.model = nextModel;
};

/** Own the native stream through cleanup and report unhandled failures to startup and the background hook. */
export const consumeClaudeSession = (input: {
  emit: ClaudeAgentSdkEventEmitter;
  /** Receives the goal changes that the adapter reads from the transcript, and the task lists. */
  emitLive: (session: ClaudeSessionContext, event: ClaudeTranscriptLiveEvent) => void;
  now: () => string;
  onBackgroundFailure: CreateClaudeAgentSdkServiceInput["onBackgroundFailure"];
  onContinuationAdmission?: () => void;
  startupValidation?: Promise<boolean>;
  session: ClaudeSession;
  sessionStore: Pick<
    ClaudeSessionStore,
    "close" | "confirmClosed" | "get" | "finish" | "ownConsumer"
  >;
}): Promise<void> => {
  const { emit, now, onBackgroundFailure, onContinuationAdmission, session, sessionStore } = input;
  const isLiveSession = (): boolean => sessionStore.get(session.externalSessionId) === session;
  let continuationAdmitted = onContinuationAdmission === undefined;
  let streamFailure: Cause.Cause<ClaudeSessionError> | undefined;
  const operation = "claudeRuntime.consumeSession";
  const wrapError = (cause: unknown): ClaudeSessionError =>
    new ClaudeSessionError(operation, [cause]);
  const emitEvent = (event: ClaudeAgentSdkEvent): void => emit(session, event);
  const emitLive = (event: ClaudeTranscriptLiveEvent): void => input.emitLive(session, event);
  let startupValid = input.startupValidation === undefined;
  const stream = Effect.tryPromise({
    try: async () => {
      for await (const message of session.query) {
        if (!startupValid) {
          startupValid = (await input.startupValidation) === true;
          if (!startupValid) continue;
        }
        if (!isLiveSession() || isClaudeSessionClosing(session)) continue;
        const timestamp = readClaudeSdkMessageTimestamp(message, now);
        // Peer hand-backs arrive as hidden replay frames.
        const peerWake = parseClaudePeerWakeUserMessage(
          message,
          isClaudeForegroundTurnActive(session),
        );
        if (peerWake?.isWake) session.replyStartedAt = timestamp;
        if (onContinuationAdmission && isClaudeContinuationAdmission(message)) {
          // The resumed turn starts here. The wait before the resume is not work.
          if (!continuationAdmitted) session.replyStartedAt ??= timestamp;
          continuationAdmitted = true;
          onContinuationAdmission();
        }
        const frame = { message, session, timestamp };
        if (applyClaudeUserMessageSignal({ ...frame, emit: emitEvent })) continue;
        if (emitClaudePromptSuggestion({ ...frame, emit: emitLive })) continue;
        handleClaudeSdkMessage({
          ...frame,
          emit: emitEvent,
          modelSelection,
          parsedUserToolResult: peerWake?.parsed,
        });
        // Task runs and pending results change only with system frames.
        if (message.type === "system") {
          publishClaudeBackgroundTasks({ session, timestamp, emit: emitLive });
        }
        observeClaudeGoalFrame({
          session,
          message,
          now,
          emit: emitLive,
          onFailure: (error) => Effect.runFork(onBackgroundFailure(error)),
        });
        if (shouldRefreshClaudeContextUsageForMessage(message)) {
          scheduleClaudeLiveContextUsageRefresh({ emit, onBackgroundFailure, session, timestamp });
        }
      }
    },
    catch: wrapError,
  }).pipe(
    Effect.catch((cause) =>
      session.abortController.signal.aborted && cause.cause instanceof AbortError
        ? Effect.void
        : Effect.fail(wrapError(withClaudeNativeProcessDiagnostic(session, cause.cause))),
    ),
  );
  const program = Effect.acquireUseRelease(
    Effect.void,
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(stream);
        if (Exit.isFailure(exit)) streamFailure = exit.cause;
        let reported = false;
        yield* runAllSteps([
          Effect.try({
            try: () => {
              if (Exit.isFailure(exit) && isLiveSession() && continuationAdmitted) {
                const redact = session.redact ?? ((text: string) => text);
                emitEvent({
                  type: "session_error",
                  externalSessionId: session.externalSessionId,
                  timestamp: now(),
                  message: redact(toSessionError(exit.cause, operation).message),
                });
                reported = true;
              }
            },
            catch: wrapError,
          }),
          Effect.try({ try: () => sessionStore.close(session), catch: wrapError }),
          sessionStore.confirmClosed(session),
          Effect.tryPromise({
            try: () => flushClaudeLiveContextUsageRefresh(session),
            catch: wrapError,
          }),
        ]);
        // A reported SDK error must not reach the host's fatal hook.
        if (Exit.isFailure(exit) && !reported) return yield* exit;
      }),
    () =>
      runAllSteps([
        Effect.tryPromise({ try: () => session.query.return().then(() => {}), catch: wrapError }),
        Effect.try({
          try: () =>
            rejectPendingAdmissions(
              session,
              new Error("The Claude Agent SDK stream ended before it acknowledged the message."),
            ),
          catch: wrapError,
        }),
        Effect.try({
          try: () =>
            rejectPendingClaudeGoalCommand(
              session,
              new Error("The Claude Agent SDK stream ended before Claude reported the goal."),
            ),
          catch: wrapError,
        }),
        Effect.try({
          try: () => {
            if (continuationAdmitted)
              sessionStore.finish(
                session,
                streamFailure
                  ? "Claude Agent SDK session stream stopped after an error."
                  : "Claude Agent SDK session stream ended.",
                emit,
                now(),
              );
          },
          catch: wrapError,
        }),
      ]),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.fail(
        toSessionError(streamFailure ? Cause.combine(streamFailure, cause) : cause, operation),
      ),
    ),
    Effect.tapError(onBackgroundFailure),
    Effect.withSpan(operation),
  );
  const consumer = Effect.runFork(program);
  sessionStore.ownConsumer(session, consumer, () => continuationAdmitted);
  const completion = Effect.runPromise(Fiber.join(consumer));
  // Startup may stop awaiting this Promise; the consumer still reports its failure.
  void completion.catch(() => {});
  return completion;
};

/**
 * Starts a turn with the message when no turn runs or waits. Otherwise it steers the running
 * turn, or throws `AgentSessionTurnActiveError` for a `new_turn` delivery. It resolves only after
 * the CLI admits the message.
 */
export const sendClaudeUserMessage = async (input: {
  emit: ClaudeAgentSdkEventEmitter;
  messageInput: SendAgentUserMessageInput;
  /**
   * The host wrote the message for the user, such as the consent of an Allow action. Claude gets
   * it as a human message, and no reader shows it as a user message.
   */
  hidden?: true | undefined;
  now: () => string;
  randomId: () => string;
  session: ClaudeSession;
  onSent?: (() => void) | undefined;
  assertCurrent?: (() => void) | undefined;
}): Promise<AcceptedAgentUserMessage> => {
  const { emit, messageInput, now, randomId, session } = input;
  const isManualCompaction =
    classifySystemSlashCommandInvocation(messageInput.parts).kind === "manual_session_compaction";
  assertAcceptingMessages(session);
  const timestamp = now();
  const messageId = messageInput.handoff?.admissionId ?? randomId();
  if (!isClaudeMessageUuid(messageId)) {
    throw new HostValidationError({
      field: "randomId",
      message: "Claude user-message IDs must be UUIDs.",
      details: { messageId },
    });
  }
  const { sdkMessage, acceptedMessage } = await prepareClaudeUserSubmission(
    messageInput,
    messageId,
    timestamp,
  );
  assertAcceptingMessages(session);
  sdkMessage.uuid = messageId;
  sdkMessage.session_id = session.externalSessionId;
  sdkMessage.timestamp = timestamp;
  if (messageInput.notice) sdkMessage.client_composed = true;
  if (input.hidden) {
    // The CLI tells the model that a synthetic message does not come from the user, so a consent
    // must keep the human origin. `client_composed` keeps its text as written.
    sdkMessage.origin = { kind: "human" };
    sdkMessage.client_composed = true;
    acceptedMessage.hidden = true;
  }
  if (messageInput.submissionId) acceptedMessage.submissionId = messageInput.submissionId;
  if (!canStartUserTurn(session)) {
    if (messageInput.delivery === "new_turn") {
      throw new AgentSessionTurnActiveError(session.externalSessionId);
    }
    return steerUserMessage({
      acceptedMessage,
      sdkMessage,
      session,
      onSent: input.onSent,
      assertCurrent: input.assertCurrent,
    });
  }
  if (messageInput.delivery === "steer")
    throw new AgentSessionMessageRefusedError(
      new Error(
        "The running turn ended before steering. Send a new turn with current host context.",
      ),
    );
  const previousActivity = session.activity;
  const previousSdkState = session.sdkState;
  const previousPendingUserTurnCount = session.pendingUserTurnCount;
  const previousForegroundTurnActive = session.foregroundTurnActive;
  if (isManualCompaction) {
    acceptedMessage.isManualCompaction = true;
  }
  if (session.model) acceptedMessage.model = session.model;
  session.acceptedUserMessages.push(acceptedMessage);
  session.pendingUserTurnCount = previousPendingUserTurnCount + 1;
  session.activity = "running";
  session.foregroundTurnActive = true;
  const admission = waitForUserMessageAdmission(session, messageId);
  try {
    input.assertCurrent?.();
    messageInput.workStartGuard?.assertCurrent();
    pushSdkMessage(session, sdkMessage);
    if (isManualCompaction) {
      beginClaudeManualCompaction({
        session,
        timestamp,
        messageId,
        emit: (event) => emit(session, event),
      });
    }
  } catch (cause) {
    admission.dispose();
    session.acceptedUserMessages.pop();
    if (isClaudeSessionStopped(session)) {
      throw cause;
    }
    session.pendingUserTurnCount = previousPendingUserTurnCount;
    session.activity = previousActivity;
    if (previousForegroundTurnActive === undefined) delete session.foregroundTurnActive;
    else session.foregroundTurnActive = previousForegroundTurnActive;
    if (previousSdkState === undefined) {
      delete session.sdkState;
    } else {
      session.sdkState = previousSdkState;
    }
    throw cause;
  }
  input.onSent?.();
  emit(session, {
    type: "session_status",
    externalSessionId: session.externalSessionId,
    timestamp,
    status: { type: "busy", message: null },
    foregroundTurnActive: true,
  });
  try {
    await admission.admitted;
  } catch (cause) {
    if (cause instanceof AgentSessionMessageRefusedError) {
      // The CLI cancelled the message, so the turn that this send started never runs.
      session.acceptedUserMessages.splice(session.acceptedUserMessages.indexOf(acceptedMessage), 1);
      applyClaudeLifecycleEvent({
        emit: (event) => emit(session, event),
        session,
        timestamp: now(),
        event: { kind: "user_turn_cancelled" },
      });
    }
    throw cause;
  }
  return toClaudeUserMessageEvent(session, acceptedMessage, "read");
};

const assertAcceptingMessages = (session: ClaudeSession): void => {
  if (session.activity !== "stopped" && !isClaudeSessionClosing(session)) {
    return;
  }
  throw new HostValidationError({
    field: "externalSessionId",
    message:
      "Claude Agent SDK session is no longer accepting messages after its SDK stream stopped.",
    details: {
      externalSessionId: session.externalSessionId,
      activity: session.activity,
    },
  });
};

const pushSdkMessage = (session: ClaudeSession, message: SDKUserMessage): void => {
  session.activeSdkUserTurnCount += 1;
  session.sdkState = "running";
  try {
    session.queue.push(message);
  } catch (error) {
    session.activeSdkUserTurnCount -= 1;
    throw error;
  }
};

/**
 * Sends a message to the running turn with SDK priority `now`. The message does not start
 * a turn, so the turn counters stay unchanged. It stays unread until the CLI echoes it.
 * A message that arrives while the model streams a reply or a tool runs stops that turn, and
 * the CLI runs the message as the next turn; see `isClaudeResultStoppedBySteer`. The CLI counts
 * a queued message in the `queued_turn_count` of a result only when its origin is user-driven, such as
 * `human`, and that check needs the count.
 */
const steerUserMessage = async (input: {
  acceptedMessage: ClaudeAcceptedUserMessage;
  sdkMessage: SDKUserMessage;
  session: ClaudeSession;
  onSent?: (() => void) | undefined;
  assertCurrent?: (() => void) | undefined;
}): Promise<AcceptedAgentUserMessage> => {
  const { acceptedMessage, sdkMessage, session } = input;
  sdkMessage.priority = "now";
  sdkMessage.origin = { kind: "human" };
  const admission = waitForUserMessageAdmission(session, acceptedMessage.messageId);
  try {
    input.assertCurrent?.();
    session.queue.push(sdkMessage);
    input.onSent?.();
  } catch (error) {
    admission.dispose();
    throw error;
  }
  session.unreadSteeredUserMessages.set(acceptedMessage.messageId, acceptedMessage);
  try {
    await admission.admitted;
  } catch (cause) {
    session.unreadSteeredUserMessages.delete(acceptedMessage.messageId);
    throw cause;
  }
  return toClaudeUserMessageEvent(
    session,
    acceptedMessage,
    session.unreadSteeredUserMessages.has(acceptedMessage.messageId) ? "queued" : "read",
  );
};

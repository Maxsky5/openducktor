import type { ClientFeedback } from "../../../platform/client-feedback";
import {
  recordImageGenerationSessionEnd,
  recordImageGenerationTurnEnd,
  recordImageGenerationTurnStart,
} from "../support/image-generation-settlement";
import type { AgentSessionLiveRef, AgentSessionTranscriptEvent } from "@openducktor/contracts";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import type { SessionTurnState } from "../support/session-turn-state";
import {
  createSessionEventBatcher,
  isImmediateSessionEvent,
  prepareForcedQueuedSessionEvents,
  type QueuedSessionEvent,
  type QueuedSessionEventBatchItem,
  shouldFlushQueuedSessionEventImmediately,
  TEXT_STREAM_INTERVAL_MS,
} from "./session-event-batching";
import type {
  EnsureSession,
  ReadSession,
  SessionTranscriptEventContext,
  SessionTranscriptEventProvenance,
  UpdateSession,
  UpdateSessionTodos,
} from "./session-event-types";
import {
  handleAssistantMessage,
  handleSessionPolicyNotice,
  handleSessionCompacted,
  handleSessionCompactionStarted,
  handleSessionError,
  handleSessionFinished,
  handleSessionIdle,
  handleSessionTurnFinished,
  handleSessionStatus,
  handleSessionTodosUpdated,
  handleTranscriptRetracted,
  handleTurnError,
  handleUserMessage,
} from "./session-lifecycle";
import { handleAssistantDelta, handleAssistantPart } from "./session-parts";

// The first update of a stream waits no longer than the updates after it.
const TRANSCRIPT_EVENT_BATCH_WINDOW_MS =
  process.env.NODE_ENV === "test" ? 0 : TEXT_STREAM_INTERVAL_MS;

type TranscriptEventDependencies = {
  feedback: ClientFeedback;
  readSession: ReadSession;
  ensureSession: EnsureSession;
  updateSession: UpdateSession;
  updateSessionTodos: UpdateSessionTodos;
  sessionTurnState: SessionTurnState;
};

type QueuedTranscriptEvent = QueuedSessionEventBatchItem<
  Extract<AgentSessionTranscriptEvent, QueuedSessionEvent>
> & { provenance: SessionTranscriptEventProvenance | undefined };

const transcriptEventContext = (
  dependencies: TranscriptEventDependencies,
  event: AgentSessionTranscriptEvent,
): SessionTranscriptEventContext => {
  const identity = toAgentSessionIdentity(event.sessionRef);
  return {
    session: {
      identity,
      key: agentSessionIdentityKey(identity),
      workspaceId: event.sessionRef.workspaceId,
    },
    store: {
      readSession: dependencies.readSession,
      ensureSession: dependencies.ensureSession,
      updateSession: dependencies.updateSession,
      isSessionObserved: (candidate) => dependencies.readSession(candidate) !== null,
    },
    turn: {
      turnMetadata: dependencies.sessionTurnState.metadata,
      recordTurnActivityTimestamp: dependencies.sessionTurnState.timing.recordTurnActivityTimestamp,
      recordTurnUserMessageTimestamp:
        dependencies.sessionTurnState.timing.recordTurnUserMessageTimestamp,
      resolveTurnDurationMs: dependencies.sessionTurnState.timing.resolveTurnDurationMs,
      clearTurnDuration: dependencies.sessionTurnState.timing.clearTurnDuration,
    },
    todos: {
      updateSessionTodos: dependencies.updateSessionTodos,
    },
  };
};

const notifyMcpReconnectStarted = (
  feedback: ClientFeedback,
  event: Extract<AgentSessionTranscriptEvent, { type: "mcp_reconnect_started" }>,
): void => {
  const details = event.errorDetails ? ` ${event.errorDetails}.` : "";
  feedback.show("info", "Reconnecting OpenDucktor MCP", {
    description: `OpenDucktor MCP is ${event.status} for ${event.workingDirectory}.${details} OpenDucktor is trying to reconnect.`,
  });
};

const dispatchTranscriptEvent = (
  dependencies: TranscriptEventDependencies,
  event: AgentSessionTranscriptEvent,
  firstTimestamp = event.timestamp,
  provenance?: SessionTranscriptEventProvenance,
): void => {
  if (!dependencies.readSession(toAgentSessionIdentity(event.sessionRef))) {
    return;
  }
  const context = transcriptEventContext(dependencies, event);
  switch (event.type) {
    case "session_policy_notice":
      handleSessionPolicyNotice(context, event);
      return;
    case "session_started":
      return;
    case "assistant_delta":
      handleAssistantDelta(context, event);
      return;
    case "image_generation_turn_started":
      context.store.updateSession(context.session.identity, (session) =>
        recordImageGenerationTurnStart(session, event.turnId),
      );
      return;
    case "image_generation_settled":
      context.store.updateSession(context.session.identity, (session) =>
        event.turnId !== undefined
          ? recordImageGenerationTurnEnd(session, event.turnId, event.reason)
          : recordImageGenerationSessionEnd(session, event.timestamp, event.reason),
      );
      return;
    case "assistant_part":
      handleAssistantPart(context, event, firstTimestamp);
      return;
    case "assistant_message":
      handleAssistantMessage(context, event, provenance);
      return;
    case "transcript_retracted":
      handleTranscriptRetracted(context, event);
      return;
    case "user_message":
      handleUserMessage(context, event, provenance);
      return;
    case "session_todos_updated":
      handleSessionTodosUpdated(context, event);
      return;
    case "session_compaction_started":
      handleSessionCompactionStarted(context, event);
      return;
    case "session_compacted":
      handleSessionCompacted(context, event);
      return;
    case "mcp_reconnect_started":
      notifyMcpReconnectStarted(dependencies.feedback, event);
      return;
    case "session_status":
      handleSessionStatus(context, event);
      return;
    case "turn_error":
      handleTurnError(context, event);
      return;
    case "session_error":
      handleSessionError(context, event);
      return;
    case "session_idle":
      handleSessionIdle(context, event, provenance);
      return;
    case "session_turn_finished":
      handleSessionTurnFinished(context, event, provenance);
      return;
    case "session_finished":
      handleSessionFinished(context, event);
      return;
  }
};

export type AgentSessionTranscriptEventConsumer = {
  handle: (
    event: AgentSessionTranscriptEvent,
    provenance?: SessionTranscriptEventProvenance,
  ) => void;
  /**
   * Applies the session's queued events without waiting for the batch window. A session
   * snapshot that reports the session as settled must not overtake the transcript events
   * the host published before it.
   */
  flushSession: (ref: AgentSessionLiveRef) => void;
  close: () => void;
};

export const createAgentSessionTranscriptEventConsumer = (
  dependencies: TranscriptEventDependencies,
  options: { batchWindowMs?: number } = {},
): AgentSessionTranscriptEventConsumer => {
  const batchWindowMs = options.batchWindowMs ?? TRANSCRIPT_EVENT_BATCH_WINDOW_MS;
  const batcher = createSessionEventBatcher();
  const queuedEventsBySession = new Map<string, QueuedTranscriptEvent[]>();
  let batchTimeoutId: ReturnType<typeof setTimeout> | null = null;

  const cancelScheduledFlush = (): void => {
    if (batchTimeoutId !== null) {
      clearTimeout(batchTimeoutId);
      batchTimeoutId = null;
    }
  };
  const forceFlushSession = (sessionKey: string): void => {
    const queued = queuedEventsBySession.get(sessionKey) ?? [];
    queuedEventsBySession.delete(sessionKey);
    for (const item of prepareForcedQueuedSessionEvents(queued)) {
      dispatchTranscriptEvent(dependencies, item.event, item.firstTimestamp, item.provenance);
    }
  };
  const flushReady = (): void => {
    cancelScheduledFlush();
    let nextDelayMs: number | null = null;
    for (const [sessionKey, queued] of queuedEventsBySession) {
      const prepared = batcher.prepareQueuedSessionEvents(queued);
      for (const item of prepared.readyEvents) {
        dispatchTranscriptEvent(dependencies, item.event, item.firstTimestamp, item.provenance);
      }
      if (prepared.deferredEvents.length === 0) {
        queuedEventsBySession.delete(sessionKey);
      } else {
        queuedEventsBySession.set(sessionKey, prepared.deferredEvents);
        if (prepared.nextDelayMs !== null) {
          nextDelayMs =
            nextDelayMs === null
              ? prepared.nextDelayMs
              : Math.min(nextDelayMs, prepared.nextDelayMs);
        }
      }
    }
    if (queuedEventsBySession.size > 0) {
      batchTimeoutId = setTimeout(flushReady, nextDelayMs ?? batchWindowMs);
    }
  };
  const scheduleFlush = (): void => {
    if (batchWindowMs <= 0) {
      flushReady();
      return;
    }
    if (batchTimeoutId === null) {
      batchTimeoutId = setTimeout(flushReady, batchWindowMs);
    }
  };

  return {
    handle: (event, provenance) => {
      const sessionKey = agentSessionIdentityKey(toAgentSessionIdentity(event.sessionRef));
      if (isImmediateSessionEvent(event)) {
        forceFlushSession(sessionKey);
        dispatchTranscriptEvent(dependencies, event, event.timestamp, provenance);
        return;
      }
      const queued = queuedEventsBySession.get(sessionKey) ?? [];
      queued.push({ routeKey: sessionKey, event, provenance });
      queuedEventsBySession.set(sessionKey, queued);
      if (shouldFlushQueuedSessionEventImmediately(event)) {
        forceFlushSession(sessionKey);
        return;
      }
      scheduleFlush();
    },
    flushSession: (ref) => {
      forceFlushSession(agentSessionIdentityKey(toAgentSessionIdentity(ref)));
    },
    close: () => {
      cancelScheduledFlush();
      for (const sessionKey of queuedEventsBySession.keys()) {
        forceFlushSession(sessionKey);
      }
      dependencies.sessionTurnState.clearAll();
    },
  };
};

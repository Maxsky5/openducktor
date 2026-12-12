import type { CodexLiveCommandOutputs } from "./codex-live-command-output";
import type { CodexAppServerRateLimitSnapshot } from "@openducktor/contracts";
import { codexTurnUsageLimit, isCodexUsageLimitTurn } from "./codex-usage-limit";
import type { CodexImageGenerationEnd } from "./codex-image-generation-state";
import type {
  AgentImageGenerationPart,
  CodexAppServerThreadStatus,
  CodexAppServerTurn,
} from "@openducktor/contracts";
import type {
  AcceptedAgentUserMessage,
  AgentEvent,
  AgentModelSelection,
  AgentSessionTodoItem,
  AgentStreamPart,
  AgentUserMessagePart,
} from "@openducktor/core";
import { serializeAgentUserMessagePartsToText } from "@openducktor/core";
import {
  codexNotificationThreadId,
  codexNotificationTurnId,
  codexTurnKey,
} from "./codex-app-server-requests";
import {
  type ActiveCodexTurn,
  MAX_CODEX_EVENT_BACKLOG_PER_SESSION,
} from "./codex-app-server-shared";
import {
  type CodexThreadStatusSnapshot,
  codexThreadStatusSnapshot,
} from "./codex-app-server-threads";
import {
  type CodexTokenUsageTotals,
  codexItemTypeMatches,
  extractCodexTokenUsageTotals,
  shouldReplaceCodexBufferedFinalAgentMessage,
  timestampFromCodexTurn,
  toStreamPart,
} from "./codex-app-server-transcript";
import { safeCodexTimestampFromMilliseconds } from "./codex-tool-timing";
import type { CodexCanonicalEvent, CodexMappingContext } from "./codex-canonical-events";
import {
  latestTodosFromCanonicalEvents,
  projectCodexCanonicalEvents,
} from "./codex-canonical-projector";
import type { CodexEventMapperPipeline } from "./codex-event-mapper-pipeline";
import type { CodexTimedThreadItem } from "./codex-event-mapper";
import { codexUserInputListToText, toDisplayParts } from "./codex-user-input-display";
import { codexUserInputsFromItem } from "./codex-user-inputs";
import type { CodexNotificationRecord, CodexSessionState, CodexUserInput } from "./types";
import { type CodexAsyncQuestionState, parseCodexAsyncQuestionItem } from "./codex-async-questions";
import type { CodexBackgroundTerminals } from "./codex-background-terminals";

type CodexReasoningItem = Extract<CodexTimedThreadItem, { type: "reasoning" }>;
type CodexAgentMessageItem = Extract<CodexTimedThreadItem, { type: "agentMessage" }>;

const CODEX_SAFETY_BUFFERING_MESSAGE =
  "Our systems are thinking a bit more about this request before responding.";
const CODEX_UNLINKED_SPAWN_ERROR = "Codex ended this subagent spawn without creating a session.";

export type CompletedAgentMessage = {
  session: CodexSessionState;
  item: CodexAgentMessageItem;
  timestamp: string;
  model?: AgentModelSelection;
};

export type CodexUserMessageEcho = {
  readonly text: string;
  /**
   * Set when a send got no conclusive answer. The echo then proves acceptance and publishes the
   * message.
   */
  messageToPublish?: AcceptedAgentUserMessage;
  /** True once Codex echoed the message. */
  echoed?: true;
};

export type CodexExpectedEcho = {
  readonly cancel: () => void;
  /** Keeps the expected echo, so a later echo publishes the accepted message. */
  readonly publishWhenEchoed: () => void;
  /** Tells if Codex already echoed the message while its request was pending. */
  readonly wasEchoed: () => boolean;
};

export type CodexStreamingContext = {
  subagentRole?: string;
  /** The output of running commands, which Codex streams before the command ends. */
  liveCommandOutputs: CodexLiveCommandOutputs;
  activeTurnsBySessionId: Map<string, ActiveCodexTurn>;
  syntheticUserMessageEchoesByThreadId: Map<string, CodexUserMessageEcho[]>;
  completedAgentMessagesByTurnKey: Map<string, CompletedAgentMessage>;
  tokenUsageByTurnKey: Map<string, CodexTokenUsageTotals>;
  modelByTurnKey: Map<string, AgentModelSelection>;
  reasoningByTurnKey: Map<string, Map<string, CodexReasoningItem>>;
  latestTodosBySessionId: Map<string, AgentSessionTodoItem[]>;
  eventMapperPipeline: CodexEventMapperPipeline;
  asyncQuestions: CodexAsyncQuestionState;
  runtimeIdForThread(threadId: string): string | undefined;
  startImageGenerationTurn(session: CodexSessionState, turnId: string, timestamp: string): void;
  settleImageGenerations(session: CodexSessionState, end: CodexImageGenerationEnd): void;
  recordStartedItemTimestamp(
    runtimeId: string,
    threadId: string,
    itemId: string,
    startedAtMs: number,
  ): void;
  takeStartedItemTimestamp(runtimeId: string, threadId: string, itemId: string): number | undefined;
  markSnapshotChanged(runtimeId: string, threadId: string): void;
  emitSessionEvent(externalSessionId: string, event: AgentEvent): void;
  bindActiveTurnId(activeTurn: ActiveCodexTurn, turnId: string, startedAtMs?: number): void;
  setSessionLiveStatus(session: CodexSessionState, liveStatus: CodexThreadStatusSnapshot): void;
  /**
   * Called when a turn of the session ends. When Codex continues the active goal of the session
   * with another turn, the session waits for that turn and keeps running. Returns true then.
   */
  continueGoalAfterTurn(session: CodexSessionState): boolean;
  /** The latest account usage snapshot of the runtime, which Codex sends before a failed turn ends. */
  latestRateLimits(runtimeId: string): CodexAppServerRateLimitSnapshot | undefined;
  /** The session has no running turn and waits for the goal turn that Codex starts. */
  isWaitingForGoalTurn(session: CodexSessionState): boolean;
  /** Ends the wait for a goal turn, for example when the thread fails. */
  stopWaitingForGoalTurn(session: CodexSessionState): void;
  /** Ends the wait for a goal turn and makes a turn that Codex started the active turn. */
  observeTurnStarted(session: CodexSessionState, turnId: string, startedAtMs: number): void;
  /** Returns and forgets the IDs of the user messages of the turn that ends. */
  takeTurnMessageIds(session: CodexSessionState): string[];
  backgroundTerminals(runtimeId: string): CodexBackgroundTerminals;
  /**
   * A turn of the session thread ended, or the thread runs no turn when `turnId` is not set.
   * The commands of that turn that still run become background terminals.
   */
  endTurnCommands(session: CodexSessionState, turnId?: string): void;
  /**
   * The session ended its reply. It stays running without a foreground turn, and emits no idle
   * signal, while a background terminal of its tree runs. Else it becomes idle.
   */
  settleIdle(session: CodexSessionState): "held" | "idle";
  /** Tells if a background terminal of the thread tree runs. */
  hasBackgroundWork(runtimeId: string, threadId: string): boolean;
  /** A new turn of the session starts, so its turn end no longer holds it running. */
  startForegroundTurn(session: CodexSessionState, turnId: string): void;
  /** Tells if a newer turn than `turnId` started on the session thread. */
  isSupersededTurn(session: CodexSessionState, turnId: string): boolean;
  /** A background terminal of the session ended. Sessions that it held running can go idle. */
  endBackgroundTerminal(session: CodexSessionState, timestamp: string): void;
  failUnlinkedSubagentSpawns(
    parentThreadId: string,
    runtimeId: string,
    error: string,
  ): AgentStreamPart[];
};

const modelForTurn = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  turnId: string | null,
): AgentModelSelection | undefined =>
  turnId ? context.modelByTurnKey.get(codexTurnKey(session.threadId, turnId)) : undefined;

const emitCodexSessionEvent = (
  context: CodexStreamingContext,
  externalSessionId: string,
  event: AgentEvent,
): void => {
  context.emitSessionEvent(externalSessionId, event);
};

const withTurnModel = (
  context: CodexStreamingContext,
  events: CodexCanonicalEvent[],
  session: CodexSessionState,
  turnId: string | null,
): CodexCanonicalEvent[] => {
  const model = modelForTurn(context, session, turnId);
  if (!model) {
    return events;
  }
  return events.map((event) => {
    if ((event.kind === "user_message" || event.kind === "assistant_message") && !event.model) {
      return { ...event, model };
    }
    return event;
  });
};

const emitCanonicalEvents = (
  context: CodexStreamingContext,
  events: CodexCanonicalEvent[],
): void => {
  const todos = latestTodosFromCanonicalEvents(events);
  if (todos) {
    const threadId = events.find((event) => event.kind === "todo_update")?.threadId;
    if (threadId) {
      context.latestTodosBySessionId.set(threadId, todos);
    }
  }
  for (const event of events) {
    if (event.kind === "assistant_message" && event.questionRequest) {
      const runtimeId = context.runtimeIdForThread(event.threadId);
      if (!runtimeId) continue;
      context.asyncQuestions.add(runtimeId, event.threadId, event.questionRequest);
      emitCodexSessionEvent(context, event.threadId, {
        ...event.questionRequest,
        type: "question_required",
        externalSessionId: event.threadId,
        timestamp: event.timestamp ?? new Date().toISOString(),
      });
    }
    if (
      event.kind === "user_message" ||
      (event.kind === "tool" && event.resolvedQuestionRequestIds !== undefined)
    ) {
      const runtimeId = context.runtimeIdForThread(event.threadId);
      if (!runtimeId) continue;
      const resolvedQuestionRequestIds =
        event.resolvedQuestionRequestIds ??
        context.asyncQuestions
          .pendingForSession(runtimeId, event.threadId)
          .map((request) => request.requestId);
      if (event.kind === "user_message") {
        event.resolvedQuestionRequestIds = resolvedQuestionRequestIds;
      }
      context.asyncQuestions.resolve(runtimeId, event.threadId, resolvedQuestionRequestIds);
      if (resolvedQuestionRequestIds.length > 0) {
        context.markSnapshotChanged(runtimeId, event.threadId);
      }
      for (const requestId of resolvedQuestionRequestIds) {
        emitCodexSessionEvent(context, event.threadId, {
          type: "question_resolved",
          requestId,
          externalSessionId: event.threadId,
          timestamp: event.timestamp ?? new Date().toISOString(),
        });
      }
    }
  }
  const liveEvents = events.filter(
    (event) => event.kind !== "assistant_message" || event.questionRequest === undefined,
  );
  for (const event of projectCodexCanonicalEvents(liveEvents)) {
    emitCodexSessionEvent(context, event.externalSessionId, event);
  }
};

const emitUnlinkedSpawnFailures = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  timestamp: string,
): void => {
  const parts = context.failUnlinkedSubagentSpawns(
    session.threadId,
    session.runtimeId,
    CODEX_UNLINKED_SPAWN_ERROR,
  );
  for (const part of parts) {
    emitCodexSessionEvent(context, session.threadId, {
      type: "assistant_part",
      externalSessionId: session.threadId,
      timestamp,
      part,
    });
  }
};

const consumeSyntheticUserMessage = (
  context: CodexStreamingContext,
  externalSessionId: string,
  message: string,
): CodexUserMessageEcho | null => {
  const pendingEchoes = context.syntheticUserMessageEchoesByThreadId.get(externalSessionId);
  if (!pendingEchoes || pendingEchoes.length === 0) {
    return null;
  }
  const normalizedMessage = normalizeSyntheticUserMessageText(message);
  const index = pendingEchoes.findIndex(
    (echo) => normalizeSyntheticUserMessageText(echo.text) === normalizedMessage,
  );
  const echo = pendingEchoes[index];
  if (!echo) {
    return null;
  }
  echo.echoed = true;
  pendingEchoes.splice(index, 1);
  if (pendingEchoes.length === 0) {
    context.syntheticUserMessageEchoesByThreadId.delete(externalSessionId);
  }
  return echo;
};

const normalizeSyntheticUserMessageText = (text: string): string =>
  text.replace(/\s+/g, " ").trim();

const recordStartedItemTimestamp = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  item: CodexTimedThreadItem,
): void => {
  if (item.startedAtMs !== undefined && item.startedAtMs !== null) {
    context.recordStartedItemTimestamp(
      session.runtimeId,
      session.threadId,
      item.id,
      item.startedAtMs,
    );
  }
};

const withRecordedStartedItemTimestamp = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  item: CodexTimedThreadItem,
): CodexTimedThreadItem => {
  const startedAtMs = context.takeStartedItemTimestamp(
    session.runtimeId,
    session.threadId,
    item.id,
  );
  if (startedAtMs === undefined || (item.startedAtMs !== undefined && item.startedAtMs !== null)) {
    return item;
  }
  return { ...item, startedAtMs };
};

let lastAcceptedUserMessageTimestamp = 0;
let acceptedUserMessageCounter = 0;

const createCodexAcceptedUserMessageId = (timestamp = Date.now()): string => {
  if (timestamp !== lastAcceptedUserMessageTimestamp) {
    lastAcceptedUserMessageTimestamp = timestamp;
    acceptedUserMessageCounter = 0;
  }

  acceptedUserMessageCounter += 1;
  return `codex-user-${timestamp}-${acceptedUserMessageCounter}`;
};

const emitFinalAgentMessage = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  item: CodexAgentMessageItem,
  timestamp: string,
  tokenUsage?: CodexTokenUsageTotals,
  model?: AgentModelSelection,
  durationMs?: number,
): void => {
  const itemId = item.id;
  const text = item.text;
  if (text) {
    const event: Extract<AgentEvent, { type: "assistant_message" }> = {
      type: "assistant_message",
      externalSessionId: session.threadId,
      timestamp,
      messageId: itemId,
      message: text,
      forkPoint: { messageId: itemId },
    };
    if (tokenUsage?.totalTokens !== undefined) {
      event.totalTokens = tokenUsage.totalTokens;
    }
    if (tokenUsage?.contextWindow !== undefined) {
      event.contextWindow = tokenUsage.contextWindow;
    }
    if (model) {
      event.model = model;
    }
    if (durationMs !== undefined) event.durationMs = durationMs;
    emitCodexSessionEvent(context, session.threadId, event);
  }
};

export const createCodexAcceptedUserMessage = ({
  session,
  parts,
  model,
  resolvedQuestionRequestIds,
  submissionId,
}: {
  session: CodexSessionState;
  parts: AgentUserMessagePart[];
  model: AgentModelSelection | undefined;
  resolvedQuestionRequestIds: readonly string[];
  submissionId?: string | undefined;
}): AcceptedAgentUserMessage => {
  const event: AcceptedAgentUserMessage = {
    type: "user_message",
    externalSessionId: session.threadId,
    timestamp: new Date().toISOString(),
    messageId: createCodexAcceptedUserMessageId(),
    message: serializeAgentUserMessagePartsToText(parts),
    parts: toDisplayParts(parts),
    state: "read",
    resolvedQuestionRequestIds: [...resolvedQuestionRequestIds],
  };

  if (model) {
    event.model = model;
  }
  if (submissionId) {
    event.submissionId = submissionId;
  }

  return event;
};

export const expectCodexUserMessageEcho = (
  context: CodexStreamingContext,
  event: AcceptedAgentUserMessage,
  input: CodexUserInput[],
): CodexExpectedEcho => {
  const echo: CodexUserMessageEcho = {
    text: codexUserInputListToText(input),
  };
  const pendingEchoes =
    context.syntheticUserMessageEchoesByThreadId.get(event.externalSessionId) ?? [];
  pendingEchoes.push(echo);
  if (pendingEchoes.length > MAX_CODEX_EVENT_BACKLOG_PER_SESSION) {
    pendingEchoes.splice(0, pendingEchoes.length - MAX_CODEX_EVENT_BACKLOG_PER_SESSION);
  }
  context.syntheticUserMessageEchoesByThreadId.set(event.externalSessionId, pendingEchoes);
  return {
    cancel: () => {
      const index = pendingEchoes.indexOf(echo);
      if (index === -1) return;
      pendingEchoes.splice(index, 1);
      if (pendingEchoes.length === 0) {
        context.syntheticUserMessageEchoesByThreadId.delete(event.externalSessionId);
      }
    },
    publishWhenEchoed: () => {
      echo.messageToPublish = event;
    },
    wasEchoed: () => echo.echoed === true,
  };
};

export const emitCodexUserMessage = (
  context: CodexStreamingContext,
  event: AcceptedAgentUserMessage,
): AcceptedAgentUserMessage => {
  emitCodexSessionEvent(context, event.externalSessionId, event);
  return event;
};

const emitAgentText = (
  context: CodexStreamingContext,
  threadId: string,
  item: CodexAgentMessageItem,
  timestamp: string,
  completed: boolean,
): void => {
  emitCodexSessionEvent(context, threadId, {
    type: "assistant_part",
    externalSessionId: threadId,
    timestamp,
    part: {
      kind: "text",
      messageId: item.id,
      partId: `${item.id}-text`,
      text: item.text,
      completed,
    },
  });
};

const emitStartedItem = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  item: CodexTimedThreadItem,
  timestamp: string,
  turnId: string,
  preparedImageGeneration?: AgentImageGenerationPart,
): void => {
  if (codexItemTypeMatches(item, "userMessage") || codexItemTypeMatches(item, "hookPrompt")) {
    return;
  }
  if (item.type === "agentMessage") {
    if (item.text) emitAgentText(context, session.threadId, item, timestamp, false);
    return;
  }
  const startedItem = item;
  recordStartedItemTimestamp(context, session, startedItem);
  const canonicalEvents = context.eventMapperPipeline.runLive(
    { kind: "item_started", item: startedItem, preparedImageGeneration },
    { source: "live", runtimeId: session.runtimeId, threadId: session.threadId, timestamp, turnId },
  );
  for (const event of projectCodexCanonicalEvents(canonicalEvents)) {
    if (event.type !== "assistant_part") {
      emitCodexSessionEvent(context, session.threadId, event);
      continue;
    }
    if (event.part.kind !== "tool") {
      emitCodexSessionEvent(context, session.threadId, event);
      continue;
    }
    emitCodexSessionEvent(context, session.threadId, {
      type: "assistant_part",
      externalSessionId: session.threadId,
      timestamp,
      part: {
        ...event.part,
        status: event.part.status === "completed" ? "running" : event.part.status,
      },
    });
  }
};

const emitCompletedItem = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  item: CodexTimedThreadItem,
  timestamp: string,
  turnId: string | null,
  receivedAtMs: number,
  preparedImageGeneration?: AgentImageGenerationPart,
): void => {
  const itemId = item.id;
  if (codexItemTypeMatches(item, "userMessage")) {
    const input = codexUserInputsFromItem(item);
    const message = codexUserInputListToText(input);
    const echo = consumeSyntheticUserMessage(context, session.threadId, message);
    if (echo) {
      // The echo of a sent message names the turn that took it.
      const activeTurn = context.activeTurnsBySessionId.get(session.threadId);
      if (activeTurn && turnId) context.bindActiveTurnId(activeTurn, turnId, receivedAtMs);
      if (echo.messageToPublish) emitCodexUserMessage(context, echo.messageToPublish);
      return;
    }
    const canonicalEvents = context.eventMapperPipeline.runLive(
      { kind: "item_completed", item },
      { source: "live", runtimeId: session.runtimeId, threadId: session.threadId, timestamp },
    );
    emitCanonicalEvents(context, withTurnModel(context, canonicalEvents, session, turnId));
    return;
  }

  if (codexItemTypeMatches(item, "hookPrompt")) {
    return;
  }

  if (codexItemTypeMatches(item, "agentMessage")) {
    const asyncQuestion = parseCodexAsyncQuestionItem(item);
    if (asyncQuestion.kind !== "not_async_question") {
      const canonicalEvents = context.eventMapperPipeline.runLive(
        { kind: "item_completed", item },
        { source: "live", runtimeId: session.runtimeId, threadId: session.threadId, timestamp },
      );
      emitCanonicalEvents(context, withTurnModel(context, canonicalEvents, session, turnId));
      return;
    }
    if (!item.text) return;
    emitAgentText(context, session.threadId, item, timestamp, true);
    if (!turnId || item.phase === "partial_answer") return;

    const turnKey = codexTurnKey(session.threadId, turnId);
    const existing = context.completedAgentMessagesByTurnKey.get(turnKey);
    if (existing && !shouldReplaceCodexBufferedFinalAgentMessage(existing.item, item)) return;
    const model = modelForTurn(context, session, turnId);
    const bufferedMessage: CompletedAgentMessage = { session, item, timestamp };
    if (model) bufferedMessage.model = model;
    context.completedAgentMessagesByTurnKey.set(turnKey, bufferedMessage);
    return;
  }

  const completedItem = withRecordedStartedItemTimestamp(context, session, item);
  const mappingContext: CodexMappingContext = {
    source: "live",
    runtimeId: session.runtimeId,
    threadId: session.threadId,
    timestamp,
  };
  if (context.subagentRole) mappingContext.subagentRole = context.subagentRole;
  if (turnId) {
    mappingContext.turnId = turnId;
  }
  const canonicalEvents = context.eventMapperPipeline.runLive(
    { kind: "item_completed", item: completedItem, preparedImageGeneration },
    mappingContext,
  );
  if (canonicalEvents.length > 0) {
    emitCanonicalEvents(context, withTurnModel(context, canonicalEvents, session, turnId));
    return;
  }

  const parts = toStreamPart(completedItem, itemId);
  for (const part of parts) {
    emitCodexSessionEvent(context, session.threadId, {
      type: "assistant_part",
      externalSessionId: session.threadId,
      timestamp,
      part,
    });
  }
};

const isThreadScopedCodexNotificationMethod = (method: string): boolean =>
  method.startsWith("thread/") || method.startsWith("turn/") || method.startsWith("item/");

const timestampFromCompletedTurnNotification = (
  notification: CodexNotificationRecord,
): string | null => {
  if (notification.method !== "turn/completed") {
    return null;
  }

  return timestampFromCodexTurn(notification.params.turn, "completedAt");
};

const timestampFromCodexNotification = (notification: CodexNotificationRecord): string => {
  if (notification.method === "item/started") {
    const timestamp = safeCodexTimestampFromMilliseconds(notification.params.startedAtMs);
    if (timestamp) {
      return timestamp;
    }
    throw new Error(
      `Codex notification '${notification.method}' is missing its runtime lifecycle timestamp.`,
    );
  }

  if (notification.method === "item/completed") {
    const timestamp = safeCodexTimestampFromMilliseconds(notification.params.completedAtMs);
    if (timestamp) {
      return timestamp;
    }
    throw new Error(
      `Codex notification '${notification.method}' is missing its runtime lifecycle timestamp.`,
    );
  }

  const completedTurnTimestamp = timestampFromCompletedTurnNotification(notification);
  if (completedTurnTimestamp) {
    return completedTurnTimestamp;
  }

  return notification.receivedAt;
};

const isCodexIdleThreadStatus = (status: CodexAppServerThreadStatus): boolean =>
  status.type === "idle" || status.type === "systemError";

const receivedAtMsFromCodexNotification = (receivedAt: string): number => {
  const receivedAtMs = Date.parse(receivedAt);
  if (!Number.isFinite(receivedAtMs)) {
    throw new Error(`Codex notification has an unparsable receivedAt timestamp '${receivedAt}'.`);
  }
  return receivedAtMs;
};

const isNotificationAtOrAfterActiveTurnStart = (
  receivedAt: string,
  activeTurn: ActiveCodexTurn,
): boolean => {
  const receivedAtMs = receivedAtMsFromCodexNotification(receivedAt);
  return receivedAtMs >= activeTurn.startedAtMs;
};

const clearTurnScopedStreamingState = (
  context: CodexStreamingContext,
  threadId: string,
  turnId: string,
): void => {
  const turnKey = codexTurnKey(threadId, turnId);
  context.completedAgentMessagesByTurnKey.delete(turnKey);
  context.tokenUsageByTurnKey.delete(turnKey);
  context.modelByTurnKey.delete(turnKey);
  context.reasoningByTurnKey.delete(turnKey);
};

const flushBufferedFinalAgentMessage = (
  context: CodexStreamingContext,
  session: CodexSessionState,
  turn: CodexAppServerTurn,
): void => {
  const turnId = turn.id;
  const turnKey = codexTurnKey(session.threadId, turnId);
  const bufferedAgentMessage = context.completedAgentMessagesByTurnKey.get(turnKey);
  if (!bufferedAgentMessage) {
    return;
  }
  const durationMs = turn.durationMs;
  if (durationMs === null) {
    throw new Error("Completed Codex turn with a final assistant message is missing durationMs.");
  }
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
    throw new Error("Completed Codex turn with a final assistant message has invalid durationMs.");
  }
  emitFinalAgentMessage(
    context,
    bufferedAgentMessage.session,
    bufferedAgentMessage.item,
    bufferedAgentMessage.timestamp,
    context.tokenUsageByTurnKey.get(turnKey),
    bufferedAgentMessage.model ?? modelForTurn(context, session, turnId),
    durationMs,
  );
};

const reasoningItems = (context: CodexStreamingContext, threadId: string, turnId: string) => {
  const key = codexTurnKey(threadId, turnId);
  let items = context.reasoningByTurnKey.get(key);
  if (!items) {
    items = new Map<string, CodexReasoningItem>();
    context.reasoningByTurnKey.set(key, items);
  }
  return items;
};

export const handleCodexPendingNotifications = async (
  context: CodexStreamingContext,
  session: CodexSessionState,
  notifications: CodexNotificationRecord[],
  preparedImageGeneration?: AgentImageGenerationPart,
): Promise<void> => {
  for (const notification of notifications) {
    const notificationThreadId = codexNotificationThreadId(notification);
    if (!notificationThreadId) {
      if (!isThreadScopedCodexNotificationMethod(notification.method)) {
        continue;
      }
      throw new Error(
        `Codex notification '${notification.method}' is missing params.threadId and cannot be applied to session '${session.threadId}'.`,
      );
    }
    if (notificationThreadId !== session.threadId) {
      throw new Error(
        `Codex notification '${notification.method}' belongs to thread '${notificationThreadId}', not session '${session.threadId}'.`,
      );
    }
    const timestamp = timestampFromCodexNotification(notification);
    context.liveCommandOutputs.follow(session, notification, (item, turnId) =>
      emitStartedItem(context, session, item, timestamp, turnId),
    );
    const notificationTurnId = codexNotificationTurnId(notification);
    const activeTurn = context.activeTurnsBySessionId.get(session.threadId);

    if (notification.method === "turn/started") {
      // Only its own start, the echo of its message, or its `turn/start` answer names the turn of
      // a request. Other notifications can belong to an earlier turn, such as a late
      // `turn/completed`.
      if (activeTurn) {
        context.bindActiveTurnId(
          activeTurn,
          notification.params.turn.id,
          receivedAtMsFromCodexNotification(notification.receivedAt),
        );
      }
      context.startForegroundTurn(session, notification.params.turn.id);
      context.observeTurnStarted(
        session,
        notification.params.turn.id,
        receivedAtMsFromCodexNotification(notification.receivedAt),
      );
      context.setSessionLiveStatus(session, {
        classification: "running",
      });
      context.startImageGenerationTurn(
        session,
        notification.params.turn.id,
        notification.receivedAt,
      );
      continue;
    }

    if (notification.method === "thread/status/changed") {
      {
        const isIdleStatus = isCodexIdleThreadStatus(notification.params.status);
        if (
          activeTurn &&
          isIdleStatus &&
          !isNotificationAtOrAfterActiveTurnStart(notification.receivedAt, activeTurn)
        ) {
          continue;
        }
        if (notification.params.status.type === "idle") context.endTurnCommands(session);
        // The turn ended, but Codex starts the next turn of the active goal by itself. A thread in
        // `systemError` starts no goal turn, so it ends the wait.
        if (notification.params.status.type === "systemError")
          context.stopWaitingForGoalTurn(session);
        const continuesGoal =
          notification.params.status.type === "idle" &&
          (context.isWaitingForGoalTurn(session) ||
            (activeTurn !== undefined && context.continueGoalAfterTurn(session)));
        if (isIdleStatus) {
          context.settleImageGenerations(
            session,
            activeTurn?.turnId
              ? {
                  scope: "turn",
                  turnId: activeTurn.turnId,
                  reason: "turn_ended",
                  timestamp: notification.receivedAt,
                }
              : { scope: "session", reason: "turn_ended", timestamp: notification.receivedAt },
          );
          emitUnlinkedSpawnFailures(context, session, timestamp);
        }
        if (continuesGoal) {
          activeTurn?.markTurnSettled();
          continue;
        }
        // Codex reports the thread idle before `turn/completed`. While a background terminal
        // runs, the turn end decides, after the final reply, if the session waits or goes idle.
        if (
          notification.params.status.type === "idle" &&
          context.hasBackgroundWork(session.runtimeId, session.threadId)
        ) {
          activeTurn?.markTurnSettled();
          continue;
        }
        const liveStatus = codexThreadStatusSnapshot(notification.params.status);
        const hasBufferedFinalAgentMessage = Boolean(
          activeTurn &&
          isIdleStatus &&
          activeTurn.turnId !== undefined &&
          context.completedAgentMessagesByTurnKey.has(
            codexTurnKey(session.threadId, activeTurn.turnId),
          ),
        );
        if (!hasBufferedFinalAgentMessage) {
          context.setSessionLiveStatus(session, liveStatus);
        }
        // The held message still owes the transcript its turn-ending evidence, so keep the
        // previous status too. Turn completion applies the idle status after the flush.
        if (activeTurn && isIdleStatus) {
          if (!hasBufferedFinalAgentMessage) {
            emitCodexSessionEvent(context, session.threadId, {
              type: "session_idle",
              externalSessionId: session.threadId,
              timestamp: notification.receivedAt,
            });
          }
          activeTurn.markTurnSettled();
        }
      }
      continue;
    }

    if (notification.method === "model/safetyBuffering/updated") {
      const isActiveTurn =
        Boolean(notificationTurnId) &&
        !activeTurn?.isTurnSettled() &&
        activeTurn?.turnId === notificationTurnId;
      if (isActiveTurn) {
        emitCodexSessionEvent(context, session.threadId, {
          type: "session_status",
          externalSessionId: session.threadId,
          timestamp,
          status: {
            type: "busy",
            message: notification.params.showBufferingUi ? CODEX_SAFETY_BUFFERING_MESSAGE : null,
          },
        });
      }
      continue;
    }

    if (notification.method === "thread/tokenUsage/updated") {
      const tokenUsage = extractCodexTokenUsageTotals(notification.params);
      const usageTurnId = notificationTurnId ?? activeTurn?.turnId ?? session.threadId;
      if (tokenUsage) {
        context.tokenUsageByTurnKey.set(codexTurnKey(session.threadId, usageTurnId), tokenUsage);
        emitCanonicalEvents(
          context,
          context.eventMapperPipeline.runLive(
            { kind: "notification", notification },
            {
              source: "live",
              runtimeId: session.runtimeId,
              threadId: session.threadId,
              turnId: usageTurnId,
              timestamp,
            },
          ),
        );
      }
      continue;
    }

    if (notification.method === "turn/plan/updated") {
      {
        const todoTurnId = notificationTurnId ?? activeTurn?.turnId ?? session.threadId;
        emitCanonicalEvents(
          context,
          context.eventMapperPipeline.runLive(
            { kind: "notification", notification },
            {
              source: "live",
              runtimeId: session.runtimeId,
              threadId: session.threadId,
              turnId: todoTurnId,
              timestamp,
            },
          ),
        );
      }
      continue;
    }

    if (notification.method !== "turn/completed") {
      const canonicalEvents = context.eventMapperPipeline.runLive(
        { kind: "notification", notification },
        (() => {
          const mappingContext: CodexMappingContext = {
            source: "live",
            runtimeId: session.runtimeId,
            threadId: session.threadId,
            timestamp,
          };
          if (notificationTurnId) {
            mappingContext.turnId = notificationTurnId;
          }
          return mappingContext;
        })(),
      );
      if (canonicalEvents.length > 0) {
        emitCanonicalEvents(
          context,
          withTurnModel(context, canonicalEvents, session, notificationTurnId),
        );
        continue;
      }
    }

    if (notification.method === "turn/completed") {
      delete session.awaitingResumedTurn;
      emitUnlinkedSpawnFailures(context, session, timestamp);
      const turn = notification.params.turn;
      const turnId = turn.id;
      context.settleImageGenerations(session, {
        scope: "turn",
        turnId,
        timestamp: notification.receivedAt,
        reason:
          turn.status === "interrupted"
            ? "interrupted"
            : turn.status === "failed"
              ? "runtime_failure"
              : "turn_ended",
      });
      if (turn.status === "completed") {
        flushBufferedFinalAgentMessage(context, session, turn);
        clearTurnScopedStreamingState(context, session.threadId, turnId);
      } else {
        clearTurnScopedStreamingState(context, session.threadId, turnId);
      }
      context.endTurnCommands(session, turnId);
      const shouldSettleActiveTurn = activeTurn && (!turnId || activeTurn.turnId === turnId);
      if (shouldSettleActiveTurn) {
        activeTurn.markTurnSettled();
      }
      // The end of an older turn leaves the session state to the newer turn.
      const endsSessionTurn =
        !context.isSupersededTurn(session, turnId) && (!activeTurn || shouldSettleActiveTurn);
      const continuesGoal =
        endsSessionTurn &&
        (context.isWaitingForGoalTurn(session) || context.continueGoalAfterTurn(session));
      if (endsSessionTurn) delete session.firstTurnHistory;
      const waitsOnBackground =
        endsSessionTurn && !continuesGoal && context.settleIdle(session) === "held";
      const turnMessageIds = endsSessionTurn ? context.takeTurnMessageIds(session) : [];
      const lifecycleEvents = context.eventMapperPipeline.runLive(
        { kind: "notification", notification },
        (() => {
          const mappingContext: CodexMappingContext = {
            source: "live",
            runtimeId: session.runtimeId,
            threadId: session.threadId,
            timestamp,
          };
          if (turnId) {
            mappingContext.turnId = turnId;
          }
          if (isCodexUsageLimitTurn(turn))
            mappingContext.usageLimit = codexTurnUsageLimit(
              context.latestRateLimits(session.runtimeId),
            );
          return mappingContext;
        })(),
      );
      if (endsSessionTurn && !continuesGoal && !waitsOnBackground) {
        emitCanonicalEvents(context, lifecycleEvents);
        continue;
      }
      // The session stays running, so the turn end does not make it idle.
      emitCanonicalEvents(
        context,
        lifecycleEvents.filter((event) => event.kind !== "session_idle"),
      );
      if (endsSessionTurn && turn.status !== "inProgress") {
        emitCodexSessionEvent(context, session.threadId, {
          type: "session_turn_finished",
          externalSessionId: session.threadId,
          timestamp,
          completionId: turnId,
          messageIds: turnMessageIds,
          turnOutcome: turn.status,
        });
      }
      continue;
    }

    if (notification.method === "item/plan/delta") {
      const { itemId, turnId, delta } = notification.params;
      if (activeTurn?.turnId === turnId && activeTurn.plan?.id === itemId) {
        activeTurn.plan.text += delta;
        emitStartedItem(context, session, { type: "plan", ...activeTurn.plan }, timestamp, turnId);
      }
      continue;
    }
    if (notification.method === "item/agentMessage/delta") {
      if (notification.params.delta) {
        emitCodexSessionEvent(context, session.threadId, {
          type: "assistant_delta",
          externalSessionId: session.threadId,
          timestamp,
          channel: "text",
          messageId: notification.params.itemId,
          delta: notification.params.delta,
        });
      }
      continue;
    }

    if (
      notification.method === "item/reasoning/textDelta" ||
      notification.method === "item/reasoning/summaryTextDelta"
    ) {
      const { threadId, turnId, itemId, delta } = notification.params;
      const summary = notification.method === "item/reasoning/summaryTextDelta";
      const index = summary ? notification.params.summaryIndex : notification.params.contentIndex;
      // Match the index bound in Codex live_thread_projection::append_indexed_text.
      if (!delta || index < 0 || index >= 1024) continue;
      const items = reasoningItems(context, threadId, turnId);
      let item = items.get(itemId);
      if (!item) {
        item = { type: "reasoning", id: itemId, summary: [], content: [] };
        items.set(itemId, item);
      }
      const section = summary ? item.summary : item.content;
      while (section.length <= index) section.push("");
      section[index] += delta;
      emitStartedItem(context, session, item, timestamp, turnId);
      continue;
    }

    if (notification.method === "item/started") {
      const { item, turnId, startedAtMs } = notification.params;
      if (session.awaitingResumedTurn) context.observeTurnStarted(session, turnId, startedAtMs);
      const turn = context.activeTurnsBySessionId.get(session.threadId);
      if (item.type === "reasoning") {
        reasoningItems(context, session.threadId, turnId).set(item.id, {
          ...item,
          summary: [...item.summary],
          content: [...item.content],
        });
      }
      if (item.type === "plan" && turn?.turnId === turnId)
        turn.plan = { id: item.id, text: item.text };
      context
        .backgroundTerminals(session.runtimeId)
        .observeStarted(session.threadId, notification.params.turnId, notification.params.item);
      emitStartedItem(
        context,
        session,
        { ...notification.params.item, startedAtMs: notification.params.startedAtMs },
        timestamp,
        notification.params.turnId,
        preparedImageGeneration,
      );
      continue;
    }

    if (notification.method === "item/completed") {
      if (notification.params.item.type === "reasoning") {
        context.reasoningByTurnKey
          .get(codexTurnKey(session.threadId, notification.params.turnId))
          ?.delete(notification.params.item.id);
      }
      if (activeTurn?.plan?.id === notification.params.item.id) delete activeTurn.plan;
      const endedBackgroundTerminal = context
        .backgroundTerminals(session.runtimeId)
        .observeCompleted(session.threadId, notification.params.item.id);
      emitCompletedItem(
        context,
        session,
        { ...notification.params.item, completedAtMs: notification.params.completedAtMs },
        timestamp,
        notificationTurnId,
        receivedAtMsFromCodexNotification(notification.receivedAt),
        preparedImageGeneration,
      );
      if (endedBackgroundTerminal) context.endBackgroundTerminal(session, timestamp);
    }
  }
};

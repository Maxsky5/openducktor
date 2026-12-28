import { CodexLiveItemUpdates } from "./codex-live-item-updates";
import type { CodexAppServerRateLimitSnapshot } from "@openducktor/contracts";
import {
  CodexImageGenerationState,
  type CodexImageGenerationEnd,
} from "./codex-image-generation-state";
import { CodexLiveImagePreparation } from "./codex-live-image-preparation";
import {
  agentSessionTranscriptEventSchema,
  codexAppServerConsumedRuntimeNotificationSchema,
  type AgentSessionLiveRef,
  type AgentSessionTranscriptEvent,
  type CodexAppServerRequestId,
  type CodexAppServerThreadResumeResult,
  isAgentSessionTranscriptEventType,
} from "@openducktor/contracts";
import type {
  AcceptedAgentUserMessage,
  AgentEvent,
  AgentModelSelection,
  AgentSessionTodoItem,
  SessionRef,
} from "@openducktor/core";
import { agentSessionStatusFromActivity } from "@openducktor/core";
import { codexServerRequestKey } from "./codex-app-server-approvals";
import { codexServerRequestThreadId, codexTurnKey } from "./codex-app-server-requests";
import {
  type CodexServerRequestHandlerContext,
  handleCodexServerRequest,
} from "./codex-app-server-server-requests";
import type { ActiveCodexTurn } from "./codex-app-server-shared";
import {
  type CodexStreamingContext,
  type CodexUserMessageEcho,
  type CodexExpectedEcho,
  type CompletedAgentMessage,
  emitCodexUserMessage,
  expectCodexUserMessageEcho,
  handleCodexPendingNotifications,
} from "./codex-app-server-streaming";
import {
  codexSessionRuntimeActivity,
  type CodexThreadStatusSnapshot,
} from "./codex-app-server-threads";
import type { CodexTokenUsageTotals } from "./codex-app-server-transcript";
import { CodexContextUsageTracker } from "./codex-context-usage-tracker";
import type { CodexAsyncQuestionState } from "./codex-async-questions";
import { parseCodexAsyncQuestionItem } from "./codex-async-questions";

import { createCodexEventMapperPipeline } from "./codex-event-mapper-pipeline";
import type { CodexSessionLookup } from "./codex-local-session-state";
import type { CodexPendingInputState } from "./codex-pending-input-state";
import { CodexResumeReplay } from "./codex-resume-replay";
import { findRetainedSessionOwner } from "./codex-retained-session-owner";
import {
  CodexRuntimeEventSubscriptions,
  type CodexRuntimeStreamEvent,
  threadIdFromRuntimeStreamEvent,
} from "./codex-runtime-events";
import type { CodexRuntimeNotification } from "./codex-runtime-event-schema";
import type { CodexSessionEventBus } from "./codex-session-event-bus";
import { codexSessionRef } from "./codex-session-ref";
import { CodexTurnEnds } from "./codex-turn-ends";
import { CodexSubagentLifecycleProjector } from "./codex-subagent-lifecycle-projector";
import type { CodexSubagentProfile, CodexSubagentScope } from "./codex-subagent-profile";
import {
  type CodexSubagentLinkState,
  type CodexSubagentRoute,
  codexSubagentRouteEventFields,
} from "./codex-subagent-link-state";
import { createCodexEventMappers } from "./event-mappers";
import { CodexGoalState } from "./codex-goal-state";
import { CodexDeniedActions, type CodexDeniedActionsAdapterDeps } from "./codex-denied-actions";
import { CodexBackgroundTerminals } from "./codex-background-terminals";
import { CodexTextAnswers } from "./codex-text-answers";
import { CodexAssetEvents } from "./codex-asset-events";
import { createActiveCodexTurn, runningTurnOf } from "./codex-turn-lifecycle";
import type {
  CodexAppServerAdapterOptions,
  CodexAppServerEventSubscriber,
  CodexNotificationRecord,
  CodexRuntimeEventQueueFailureHandler,
  CodexServerRequestRecord,
  CodexSessionContextUsage,
  CodexSessionState,
  CodexUserInput,
} from "./types";

type CodexRuntimeSessionEventsDepsBase = {
  prepareImageGenerations?: CodexAppServerAdapterOptions["prepareImageGenerations"];
  respondServerRequest: CodexAppServerAdapterOptions["respondServerRequest"];
  resolveWorkflowRolePolicy: CodexAppServerAdapterOptions["resolveWorkflowRolePolicy"];
  onLiveSessionMutation?: (mutation: CodexRuntimeLiveSessionMutation) => void | Promise<void>;
  onCatalogInvalidated?: CodexAppServerAdapterOptions["onCatalogInvalidated"];
  sessions: CodexSessionLookup;
  activeTurnsBySessionId: Map<string, ActiveCodexTurn>;
  sessionEvents: CodexSessionEventBus;
  pendingInput: CodexPendingInputState;
  asyncQuestions: CodexAsyncQuestionState;
  subagents: CodexSubagentLinkState;
  readSubagentProfile(
    runtimeId: string,
    childThreadId: string,
    scope: CodexSubagentScope,
  ): Promise<CodexSubagentProfile>;
  deniedActions: CodexDeniedActionsAdapterDeps;
  updateThreadStatus(runtimeId: string, threadId: string, status: CodexThreadStatusSnapshot): void;
};

type CodexRuntimeSessionEventsStreamingDeps = CodexRuntimeSessionEventsDepsBase & {
  subscribeEvents: CodexAppServerEventSubscriber;
  onRuntimeEventQueueFailure: CodexRuntimeEventQueueFailureHandler;
};

type CodexRuntimeSessionEventsRequestOnlyDeps = CodexRuntimeSessionEventsDepsBase & {
  subscribeEvents?: undefined;
  onRuntimeEventQueueFailure?: never;
};

type CodexRuntimeSessionEventsDeps =
  | CodexRuntimeSessionEventsStreamingDeps
  | CodexRuntimeSessionEventsRequestOnlyDeps;

type CodexServerRequestEnvelope = {
  request: CodexServerRequestRecord;
  receivedAt: string;
  retainedSession: CodexSessionState;
  targetSession: CodexSessionState;
};

type CodexRuntimeStreamEventSessionOwner = {
  retainedSession: CodexSessionState;
  targetSession: CodexSessionState;
};

type CodexThreadDiffState = {
  latestTurnId: string;
  byTurnId: Map<string, string>;
};

export type CodexRuntimeLiveSessionMutation = {
  runtimeId: string;
  transcriptEvents: AgentSessionTranscriptEvent[];
  changedSessionIds: Set<string>;
  catalogInvalidated: boolean;
  fault?: string;
  faultRef?: AgentSessionLiveRef;
};

/** A mutation that changes nothing on the host, so the adapter does not send it. */
const isEmptyMutation = (mutation: CodexRuntimeLiveSessionMutation): boolean =>
  mutation.transcriptEvents.length === 0 &&
  mutation.changedSessionIds.size === 0 &&
  !mutation.catalogInvalidated &&
  mutation.fault === undefined;

const receivedAtMsFromRuntimeStreamEvent = (receivedAt: string): number => {
  const receivedAtMs = Date.parse(receivedAt);
  if (!Number.isFinite(receivedAtMs)) {
    throw new Error(
      `Codex app-server stream event has an unparsable receivedAt timestamp '${receivedAt}'.`,
    );
  }
  return receivedAtMs;
};

const serverRequestFromRuntimeEvent = (
  event: Extract<CodexRuntimeStreamEvent, { kind: "server_request" }>,
  retainedSession: CodexSessionState,
  targetSession: CodexSessionState,
): CodexServerRequestEnvelope => ({
  request: event.message,
  receivedAt: event.receivedAt,
  retainedSession,
  targetSession,
});

const isServerRequestStreamEvent = (event: CodexRuntimeStreamEvent): boolean =>
  event.kind === "server_request" ||
  (event.kind === "fault" && event.sourceKind === "server_request");

const routedSession = (
  retainedSession: CodexSessionState,
  targetExternalSessionId: string,
): CodexSessionState => {
  const session: CodexSessionState = {
    ...retainedSession,
    summary: {
      ...retainedSession.summary,
      externalSessionId: targetExternalSessionId,
      title: targetExternalSessionId,
    },
    threadId: targetExternalSessionId,
  };
  delete session.firstTurnHistory;
  return session;
};

export class CodexRuntimeSessionEvents {
  private readonly liveImages: CodexLiveImagePreparation;
  private readonly imageGenerations = new CodexImageGenerationState();
  private readonly handledStreamRequestKeysByRuntimeId = new Map<
    string,
    Map<string, Set<string>>
  >();
  private readonly syntheticUserMessageEchoesByThreadId = new Map<string, CodexUserMessageEcho[]>();
  private readonly completedAgentMessagesByTurnKey = new Map<string, CompletedAgentMessage>();
  private readonly tokenUsageByTurnKey = new Map<string, CodexTokenUsageTotals>();
  private readonly modelByTurnKey = new Map<string, AgentModelSelection>();
  private readonly startedItemTimestampsByRuntimeId = new Map<
    string,
    Map<string, Map<string, number>>
  >();
  private readonly latestTodosBySessionId = new Map<string, AgentSessionTodoItem[]>();
  private readonly threadDiffsByRuntimeId = new Map<string, Map<string, CodexThreadDiffState>>();
  private readonly runtimeEventProcessingByRuntimeId = new Map<string, Promise<void>>();
  readonly resumeReplay: CodexResumeReplay;
  private readonly runtimeEventGenerationByRuntimeId = new Map<string, symbol>();
  private readonly activeMutationByRuntimeId = new Map<string, CodexRuntimeLiveSessionMutation>();
  private readonly eventMapperPipeline: ReturnType<typeof createCodexEventMapperPipeline>;
  private readonly runtimeEventSubscriptions: CodexRuntimeEventSubscriptions;
  private readonly subagentLifecycle: CodexSubagentLifecycleProjector;
  private readonly subagentProfileReads = new WeakMap<
    CodexSessionState,
    Map<string, Promise<CodexSubagentProfile>>
  >();
  private readonly contextUsage: CodexContextUsageTracker;
  private readonly goalState = new CodexGoalState();
  private readonly liveItemUpdates = new CodexLiveItemUpdates((runtimeId, update) =>
    this.enqueueLiveUpdate(runtimeId, update),
  );
  /** The answers of text generation threads, which have no session. */
  readonly textAnswers = new CodexTextAnswers();
  /** The calls that a policy denied in live sessions, and the denials that the user can allow. */
  readonly deniedActions: CodexDeniedActions;
  /** The background terminals that this adapter saw start live, per runtime. */
  private readonly backgroundTerminalsByRuntimeId = new Map<string, CodexBackgroundTerminals>();
  private readonly turnEnds = new CodexTurnEnds();
  readonly assetEvents = new CodexAssetEvents();
  /** The goal reads of the adapter. Only Codex goal notifications change a goal. */
  readonly goals: Pick<
    CodexGoalState,
    "goal" | "mayBeActive" | "revision" | "beginActivation" | "acceptActivation"
  > = this.goalState;
  /** The user messages of the current turn of each session, by runtime and thread. */
  private readonly turnMessageIdsByRuntimeId = new Map<string, Map<string, string[]>>();
  /** The latest account usage snapshot of each runtime. */
  private readonly rateLimitsByRuntimeId = new Map<string, CodexAppServerRateLimitSnapshot>();

  constructor(private readonly deps: CodexRuntimeSessionEventsDeps) {
    this.resumeReplay = new CodexResumeReplay(deps.sessions, (runtimeId) =>
      this.inRuntimeEventOrder(runtimeId, () => undefined),
    );
    this.liveImages = new CodexLiveImagePreparation(deps.prepareImageGenerations);
    this.eventMapperPipeline = createCodexEventMapperPipeline(
      createCodexEventMappers(deps.subagents),
    );
    this.runtimeEventSubscriptions = new CodexRuntimeEventSubscriptions(deps.subscribeEvents);
    this.contextUsage = new CodexContextUsageTracker();
    this.deniedActions = new CodexDeniedActions({
      ...deps.deniedActions,
      sessions: deps.sessions,
      subagents: deps.subagents,
      activeTurnsBySessionId: deps.activeTurnsBySessionId,
      resolveTargetSession: (runtimeId, threadId) =>
        this.resolveRuntimeStreamEventSessionOwner(threadId, runtimeId)?.targetSession,
      emitPart: (session, part, timestamp) =>
        this.emitSessionEventForSession(session, {
          type: "assistant_part",
          externalSessionId: session.threadId,
          timestamp,
          part,
        }),
      markSnapshotChanged: (runtimeId, threadId) => this.markSnapshotChanged(runtimeId, threadId),
      enqueueLiveUpdate: (runtimeId, update) => this.enqueueLiveUpdate(runtimeId, update),
    });
    this.subagentLifecycle = new CodexSubagentLifecycleProjector({
      sessions: deps.sessions,
      subagents: deps.subagents,
      emitParentSessionEvent: (externalSessionId, event) =>
        this.emitSessionEvent(externalSessionId, event),
    });
    deps.subagents.onSnapshotChanged((route) => {
      const runtimeId =
        route.runtimeId ?? deps.sessions.get(route.parentExternalSessionId)?.runtimeId;
      if (runtimeId) {
        this.markSnapshotChanged(runtimeId, route.childExternalSessionId);
      }
    });
    deps.subagents.onRouteLearned((route) => {
      this.applyLearnedSubagentRoute(route);
    });
  }

  ensureRuntimeEventSubscription(runtimeId: string): Promise<void> {
    const { subscribeEvents, onRuntimeEventQueueFailure } = this.deps;
    if (!subscribeEvents) {
      throw new Error(
        `Cannot observe Codex runtime '${runtimeId}' because live event subscription is unavailable.`,
      );
    }
    let generation = this.runtimeEventGenerationByRuntimeId.get(runtimeId);
    if (!generation) {
      generation = Symbol(runtimeId);
      this.runtimeEventGenerationByRuntimeId.set(runtimeId, generation);
    }
    return this.runtimeEventSubscriptions.ensure(
      runtimeId,
      this.resumeReplay.route((event) =>
        this.enqueueRuntimeStreamEvent(event, generation, onRuntimeEventQueueFailure),
      ),
    );
  }

  stopRuntimeEventSubscription(runtimeId: string): void {
    try {
      this.runtimeEventSubscriptions.stop(runtimeId);
    } finally {
      this.contextUsage.clearRuntime(runtimeId);
    }
  }

  clearRuntime(runtimeId: string): void {
    this.liveItemUpdates.finishAll(runtimeId);
    this.deniedActions.clearRuntime(runtimeId);
    this.backgroundTerminalsByRuntimeId
      .get(runtimeId)
      ?.close(new Error(`OpenDucktor released the Codex runtime '${runtimeId}'.`));
    this.backgroundTerminalsByRuntimeId.delete(runtimeId);
    this.turnEnds.clear(runtimeId);
    this.goalState.clearRuntime(runtimeId);
    this.textAnswers.clearRuntime(runtimeId);
    this.assetEvents.clearRuntime(runtimeId);
    this.turnMessageIdsByRuntimeId.delete(runtimeId);
    this.rateLimitsByRuntimeId.delete(runtimeId);
    this.liveImages.cancel(runtimeId);
    this.imageGenerations.clearRuntime(runtimeId);
    this.runtimeEventGenerationByRuntimeId.delete(runtimeId);
    this.runtimeEventProcessingByRuntimeId.delete(runtimeId);
    try {
      this.stopRuntimeEventSubscription(runtimeId);
    } finally {
      this.subagentLifecycle.clearRuntime(runtimeId);
      this.clearStartedItemTimestampsForRuntime(runtimeId);
      this.handledStreamRequestKeysByRuntimeId.delete(runtimeId);
      this.threadDiffsByRuntimeId.delete(runtimeId);
      this.activeMutationByRuntimeId.delete(runtimeId);
    }
  }

  forgetHandledServerRequest(
    runtimeId: string,
    threadId: string,
    requestId: CodexAppServerRequestId,
  ): void {
    const handledRequestKeysByThreadId = this.handledStreamRequestKeysByRuntimeId.get(runtimeId);
    const handledRequestKeys = handledRequestKeysByThreadId?.get(threadId);
    handledRequestKeys?.delete(codexServerRequestKey(requestId));
    if (handledRequestKeys?.size === 0) {
      handledRequestKeysByThreadId?.delete(threadId);
    }
    if (handledRequestKeysByThreadId?.size === 0) {
      this.handledStreamRequestKeysByRuntimeId.delete(runtimeId);
    }
  }

  latestContextUsage(runtimeId: string, threadId: string): CodexSessionContextUsage | null {
    return this.contextUsage.latest(runtimeId, threadId);
  }

  initializeFreshThread(runtimeId: string, threadId: string): void {
    this.contextUsage.initializeFreshThread(runtimeId, threadId);
    this.latestTodosBySessionId.set(threadId, []);
  }

  notifyDeferredSettings(
    session: CodexSessionState,
    reason: "disabled" | "targetUnavailable" | "reviewChanged",
  ): void {
    this.enqueueLiveUpdate(session.runtimeId, () => {
      if (!this.isRetainedSession(session)) return;
      this.publishSessionEvent(session, {
        type: "session_policy_notice",
        externalSessionId: session.threadId,
        timestamp: new Date().toISOString(),
        messageId: crypto.randomUUID(),
        title: "Settings saved for the next turn",
        message: {
          disabled:
            "Codex has disabled live model changes for this thread. The running turn keeps its current settings.",
          targetUnavailable: "The turn ended before Codex could apply the new settings.",
          reviewChanged:
            "The selected model has a different node REPL review requirement. Codex will keep the current model for this turn.",
        }[reason],
      });
    });
  }

  private enqueueRuntimeStreamEvent(
    event: CodexRuntimeStreamEvent,
    generation: symbol,
    onRuntimeEventQueueFailure: CodexRuntimeEventQueueFailureHandler,
  ): void {
    this.enqueueRuntimeWork(
      event.runtimeId,
      generation,
      () => this.processRuntimeStreamEventMutation(event, generation),
      onRuntimeEventQueueFailure,
    );
  }

  /**
   * Runs an update that no runtime event carries, such as running output that a timer started,
   * after the runtime events before it. Its events reach the host in their own update, as the
   * events of a runtime event do. A runtime without a generation was cleared, and its sessions
   * ended with it.
   */
  private enqueueLiveUpdate(runtimeId: string, update: () => void): void {
    const { onRuntimeEventQueueFailure } = this.deps;
    const generation = this.runtimeEventGenerationByRuntimeId.get(runtimeId);
    if (!onRuntimeEventQueueFailure || !generation) return;
    this.enqueueRuntimeWork(
      runtimeId,
      generation,
      () => this.processLiveUpdate(runtimeId, update),
      onRuntimeEventQueueFailure,
    );
  }

  /** Runs the work of a runtime in order, and drops it when the runtime is cleared before it. */
  private enqueueRuntimeWork(
    runtimeId: string,
    generation: symbol,
    work: () => Promise<void>,
    onRuntimeEventQueueFailure: CodexRuntimeEventQueueFailureHandler,
  ): void {
    void this.appendRuntimeWork(
      runtimeId,
      () => {
        if (this.runtimeEventGenerationByRuntimeId.get(runtimeId) !== generation) {
          return;
        }
        return work();
      },
      onRuntimeEventQueueFailure,
    );
  }

  /**
   * Runs `work` after the runtime events that the adapter already received, and before the events
   * that it receives later. The caller gets the result or the failure of `work`.
   */
  inRuntimeEventOrder<T>(runtimeId: string, work: () => T): Promise<T> {
    return this.appendRuntimeWork(runtimeId, work, () => undefined);
  }

  /** Appends `work` to the queue of the runtime. `onFailure` runs before the next work starts. */
  private appendRuntimeWork<T>(
    runtimeId: string,
    work: () => T | Promise<T>,
    onFailure: CodexRuntimeEventQueueFailureHandler,
  ): Promise<T> {
    const previous = this.runtimeEventProcessingByRuntimeId.get(runtimeId) ?? Promise.resolve();
    const processing = previous.then(work);
    const cleanup = processing.then(
      () => undefined,
      (error) => onFailure({ runtimeId, error }),
    );
    this.runtimeEventProcessingByRuntimeId.set(runtimeId, cleanup);
    void cleanup.then(() => {
      if (this.runtimeEventProcessingByRuntimeId.get(runtimeId) === cleanup) {
        this.runtimeEventProcessingByRuntimeId.delete(runtimeId);
      }
    });
    return processing;
  }

  /**
   * Gives the events that `run` emits for a runtime to a new mutation, and forgets the mutation
   * when `run` ends.
   */
  private async withActiveMutation(
    runtimeId: string,
    run: (mutation: CodexRuntimeLiveSessionMutation) => Promise<void>,
  ): Promise<void> {
    const mutation: CodexRuntimeLiveSessionMutation = {
      runtimeId,
      transcriptEvents: [],
      changedSessionIds: new Set(),
      catalogInvalidated: false,
    };
    this.activeMutationByRuntimeId.set(runtimeId, mutation);
    try {
      await run(mutation);
    } finally {
      if (this.activeMutationByRuntimeId.get(runtimeId) === mutation) {
        this.activeMutationByRuntimeId.delete(runtimeId);
      }
    }
  }

  private processLiveUpdate(runtimeId: string, update: () => void): Promise<void> {
    return this.withActiveMutation(runtimeId, async (mutation) => {
      update();
      if (isEmptyMutation(mutation)) return;
      await this.deps.onLiveSessionMutation?.(mutation);
    });
  }

  private processRuntimeStreamEventMutation(
    event: CodexRuntimeStreamEvent,
    generation: symbol,
  ): Promise<void> {
    return this.withActiveMutation(event.runtimeId, async (mutation) => {
      let owner: CodexRuntimeStreamEventSessionOwner | undefined;
      try {
        owner = this.prepareRuntimeStreamEvent(event);
        if (event.kind === "fault") {
          throw new Error(event.message);
        }
        if (owner) {
          await this.processRuntimeStreamEventForSession(owner, event);
        }
      } catch (error) {
        this.loseCommandEndsOfFailedNotification(event, this.errorMessage(error));
        if (!this.runtimeStreamEventCanDeliver(event.runtimeId, generation, owner)) {
          return;
        }
        const retainedOwner = owner ?? this.runtimeStreamEventSessionOwner(event);
        mutation.fault = this.errorMessage(error);
        if (retainedOwner) {
          mutation.faultRef = codexSessionRef(retainedOwner.targetSession);
        }
        this.emitRuntimeStreamEventError(event, error, retainedOwner);
      }
      if (!this.runtimeStreamEventCanDeliver(event.runtimeId, generation, owner)) {
        return;
      }
      const deliveries: Array<{ label: string; run: () => void | Promise<void> }> = [];
      if (mutation.catalogInvalidated && this.deps.onCatalogInvalidated) {
        deliveries.push({
          label: "catalog invalidation",
          run: () =>
            this.deps.onCatalogInvalidated?.({ runtimeId: event.runtimeId, catalog: "skills" }),
        });
      }
      if (this.deps.onLiveSessionMutation && !isEmptyMutation(mutation)) {
        deliveries.push({
          label: "live session mutation",
          run: () => this.deps.onLiveSessionMutation?.(mutation),
        });
      }
      const deliveryResults = await Promise.allSettled(
        deliveries.map(({ run }) => Promise.resolve().then(run)),
      );
      const failures = deliveryResults.flatMap((result, index) =>
        result.status === "rejected"
          ? [{ label: deliveries[index]?.label ?? "unknown delivery", error: result.reason }]
          : [],
      );
      if (failures.length === 1) {
        throw failures[0]?.error;
      }
      if (failures.length > 1) {
        const aggregate = new AggregateError(
          failures.map(({ error }) => error),
          `Codex runtime '${event.runtimeId}' delivery failed: ${failures
            .map(({ label, error }) => `${label}: ${this.errorMessage(error)}`)
            .join("; ")}.`,
        );
        throw aggregate;
      }
    });
  }

  /**
   * A notification that the adapter cannot apply can be the end of a command that Stop session
   * waits for. A notification without a thread ends no command, but an invalid one can.
   */
  private loseCommandEndsOfFailedNotification(
    event: CodexRuntimeStreamEvent,
    reason: string,
  ): void {
    const threadId = threadIdFromRuntimeStreamEvent(event);
    const isLostNotification =
      event.kind === "notification"
        ? threadId !== null
        : event.kind === "fault" && event.sourceKind === "notification";
    if (!isLostNotification) return;
    this.backgroundTerminalsByRuntimeId.get(event.runtimeId)?.loseThreadEvents(threadId, reason);
  }

  latestTodos(externalSessionId: string): AgentSessionTodoItem[] | undefined {
    return this.latestTodosBySessionId.get(externalSessionId);
  }

  rememberTodos(externalSessionId: string, todos: AgentSessionTodoItem[]): void {
    this.latestTodosBySessionId.set(externalSessionId, todos);
  }

  sessionDiff(runtimeId: string, threadId: string, turnId?: string): string {
    const threadDiff = this.threadDiffsByRuntimeId.get(runtimeId)?.get(threadId);
    const selectedTurnId = turnId ?? threadDiff?.latestTurnId;
    const diff = selectedTurnId ? threadDiff?.byTurnId.get(selectedTurnId) : undefined;
    if (diff === undefined) {
      const turnDetail = turnId ? ` turn '${turnId}'` : " its latest turn";
      throw new Error(
        `Codex app-server has not streamed a turn/diff/updated notification for thread '${threadId}'${turnDetail} on runtime '${runtimeId}'.`,
      );
    }
    return diff;
  }

  clearSession(externalSessionId: string, runtimeId?: string): void {
    if (runtimeId !== undefined) {
      this.goalState.forgetThread(runtimeId, externalSessionId);
      this.turnEnds.clear(runtimeId, externalSessionId);
    }
    for (const [messageRuntimeId, messageIds] of this.turnMessageIdsByRuntimeId) {
      if (runtimeId === undefined || runtimeId === messageRuntimeId)
        messageIds.delete(externalSessionId);
    }
    this.liveImages.cancel(runtimeId, externalSessionId);
    this.imageGenerations.clearSession(externalSessionId, runtimeId);
    const routedDescendantThreadIds =
      runtimeId === undefined
        ? []
        : this.deps.subagents
            .descendantRoutesForParent(externalSessionId, runtimeId, (route) => {
              const retainedChild = this.deps.sessions.get(route.childExternalSessionId);
              return retainedChild?.runtimeId !== runtimeId;
            })
            .map((route) => route.childExternalSessionId);
    this.subagentLifecycle.clearSession(externalSessionId, runtimeId);
    this.deniedActions.clearThread(runtimeId, externalSessionId);
    if (runtimeId !== undefined) {
      const ancestorIds = this.threadAndAncestorIds(runtimeId, externalSessionId).slice(1);
      this.clearStartedItemTimestampsForSession(runtimeId, externalSessionId);
      this.liveItemUpdates.finishAll(runtimeId, externalSessionId);
      for (const threadId of routedDescendantThreadIds) {
        this.liveImages.cancel(runtimeId, threadId);
        this.imageGenerations.clearSession(threadId, runtimeId);
        this.deniedActions.clearThread(runtimeId, threadId);
        this.clearStartedItemTimestampsForSession(runtimeId, threadId);
        this.liveItemUpdates.finishAll(runtimeId, threadId);
      }
      // The ancestors cannot confirm the end of the unresolved work of the released threads.
      const lost = this.backgroundTerminals(runtimeId).releaseThreads(
        [externalSessionId, ...routedDescendantThreadIds],
        ancestorIds[0],
      );
      if (lost)
        for (const ancestorId of ancestorIds) this.markSnapshotChanged(runtimeId, ancestorId);
    }
    this.clearHandledStreamRequestKeys(externalSessionId, runtimeId);
    this.syntheticUserMessageEchoesByThreadId.delete(externalSessionId);
    this.latestTodosBySessionId.delete(externalSessionId);
    this.clearSessionDiffs(externalSessionId, runtimeId);
    this.contextUsage.clearSession(externalSessionId, runtimeId);
    this.clearTurnScopedMap(this.completedAgentMessagesByTurnKey, externalSessionId);
    this.clearTurnScopedMap(this.tokenUsageByTurnKey, externalSessionId);
    this.clearTurnScopedMap(this.modelByTurnKey, externalSessionId);
  }

  readRunningItems(runtimeId: string, threadId: string, turnId: string) {
    return this.liveItemUpdates.snapshot({ runtimeId, threadId, turnId });
  }

  readRunningTurnModel(
    runtimeId: string,
    threadId: string,
    turnId: string,
  ): AgentModelSelection | undefined {
    const active = this.deps.activeTurnsBySessionId.get(threadId);
    return active?.model &&
      active.session.runtimeId === runtimeId &&
      active.turnId === turnId &&
      !active.isTurnSettled()
      ? { ...active.model }
      : undefined;
  }

  bindActiveTurnId(activeTurn: ActiveCodexTurn, turnId: string, startedAtMs?: number): void {
    if (activeTurn.turnId && activeTurn.turnId !== turnId) {
      return;
    }

    if (startedAtMs !== undefined && !Number.isFinite(startedAtMs)) {
      throw new Error("Codex active turn was bound with an invalid start timestamp.");
    }

    const didBind = !activeTurn.turnId;
    if (didBind) {
      const turnStartRequestSentAtMs = activeTurn.turnStartRequestSentAtMs;
      if (turnStartRequestSentAtMs === null) {
        return;
      }
      if (startedAtMs !== undefined && startedAtMs < turnStartRequestSentAtMs) {
        return;
      }
    }

    activeTurn.turnId = turnId;
    if (startedAtMs !== undefined && (didBind || startedAtMs < activeTurn.startedAtMs)) {
      activeTurn.startedAtMs = startedAtMs;
    } else if (didBind) {
      activeTurn.startedAtMs = Date.now();
    }
    if (activeTurn.model)
      this.modelByTurnKey.set(codexTurnKey(activeTurn.session.threadId, turnId), activeTurn.model);
  }

  bindPendingInputToActiveTurn(externalSessionId: string, activeTurn: ActiveCodexTurn): void {
    this.deps.pendingInput.bindActiveTurn(externalSessionId, activeTurn);
  }

  /** The background terminals of the runtime. */
  backgroundTerminals(runtimeId: string): CodexBackgroundTerminals {
    let terminals = this.backgroundTerminalsByRuntimeId.get(runtimeId);
    if (!terminals) {
      terminals = new CodexBackgroundTerminals(
        (threadId) => new Set(this.treeThreadIds(runtimeId, threadId)),
      );
      this.backgroundTerminalsByRuntimeId.set(runtimeId, terminals);
    }
    return terminals;
  }

  /** The reply of the thread ended, and only background terminals of its tree keep it running. */
  isWaitingOnBackground(runtimeId: string, threadId: string): boolean {
    return (
      this.backgroundTerminals(runtimeId).isHeld(threadId) &&
      runningTurnOf(this.deps.activeTurnsBySessionId, threadId) === null &&
      this.hasBackgroundWork(runtimeId, threadId)
    );
  }

  /** Tells if a background terminal of the thread tree runs. */
  hasBackgroundWork(runtimeId: string, threadId: string): boolean {
    return this.backgroundTerminals(runtimeId).hasBackgroundTerminals(threadId);
  }

  private treeThreadIds(runtimeId: string, threadId: string): string[] {
    return [
      threadId,
      ...this.deps.subagents
        .descendantRoutesForParent(threadId, runtimeId, () => true)
        .map((route) => route.childExternalSessionId),
    ];
  }

  /** The thread and the threads above it, nearest first. */
  private threadAndAncestorIds(runtimeId: string, threadId: string): string[] {
    const threadIds = [threadId];
    let route = this.deps.subagents.routeForChild(threadId, runtimeId);
    while (route && !threadIds.includes(route.parentExternalSessionId)) {
      threadIds.push(route.parentExternalSessionId);
      route = this.deps.subagents.routeForChild(route.parentExternalSessionId, runtimeId);
    }
    return threadIds;
  }

  /** Ancestor snapshots list the background terminals of their descendants. */
  private markBackgroundTerminalsChanged(runtimeId: string, threadId: string): void {
    for (const id of this.threadAndAncestorIds(runtimeId, threadId)) {
      this.markSnapshotChanged(runtimeId, id);
    }
  }

  /** Waits until Codex confirms the end of an interrupted turn, unless a newer turn started. */
  async waitForTurnEnd({ runtimeId, threadId }: CodexSessionState, turnId: string): Promise<void> {
    if (this.backgroundTerminals(runtimeId).isSupersededTurn(threadId, turnId)) return;
    await this.turnEnds.confirmed(runtimeId, threadId, turnId);
  }

  private endTurnCommands(session: CodexSessionState, turnId?: string): void {
    const { runtimeId, threadId } = session;
    this.liveItemUpdates.finishAll(runtimeId, threadId, turnId);
    const terminals = this.backgroundTerminals(runtimeId);
    if (!terminals.markTurnEnded(threadId, turnId)) return;
    this.markBackgroundTerminalsChanged(runtimeId, threadId);
    // An ancestor whose reply already ended now waits on the new terminal. The thread itself and
    // an ancestor that still replies decide at the end of their reply.
    for (const ancestorId of this.threadAndAncestorIds(runtimeId, threadId).slice(1)) {
      if (terminals.isHeld(ancestorId)) continue;
      if (!this.hasEndedReply(runtimeId, ancestorId)) continue;
      terminals.hold(ancestorId);
      const ancestor = this.deps.sessions.get(ancestorId);
      if (ancestor?.runtimeId === runtimeId) {
        this.setSessionLiveStatus(ancestor, { classification: "running" });
      }
    }
  }

  /** Tells if the thread runs no reply and waits for no goal turn. */
  private hasEndedReply(runtimeId: string, threadId: string): boolean {
    if (runningTurnOf(this.deps.activeTurnsBySessionId, threadId)) return false;
    const session = this.deps.sessions.get(threadId);
    if (session?.runtimeId === runtimeId) {
      return !this.isWaitingForGoalTurn(session) && codexSessionRuntimeActivity(session) === "idle";
    }
    const childStatus = this.deps.subagents.statusForChild(threadId, runtimeId);
    return childStatus !== "pending" && childStatus !== "running";
  }

  /**
   * The session ended its reply. It stays running, held, while background terminals of its tree
   * run. Else it becomes idle. Each idle path calls this, so no path skips the hold.
   */
  settleIdle(session: CodexSessionState): "held" | "idle" {
    if (this.hasBackgroundWork(session.runtimeId, session.threadId)) {
      this.backgroundTerminals(session.runtimeId).hold(session.threadId);
      this.setSessionLiveStatus(session, { classification: "running" });
      return "held";
    }
    this.setSessionLiveStatus(session, { classification: "idle" });
    return "idle";
  }

  private startForegroundTurn(session: CodexSessionState, turnId: string): void {
    if (this.backgroundTerminals(session.runtimeId).startTurn(session.threadId, turnId)) {
      this.markSnapshotChanged(session.runtimeId, session.threadId);
    }
  }

  /** Each session that the ended terminal held running goes idle when no terminal holds it. */
  private endBackgroundTerminal(session: CodexSessionState, timestamp: string): void {
    const { runtimeId } = session;
    const terminals = this.backgroundTerminals(runtimeId);
    for (const threadId of this.threadAndAncestorIds(runtimeId, session.threadId)) {
      this.markSnapshotChanged(runtimeId, threadId);
      if (
        !terminals.isHeld(threadId) ||
        runningTurnOf(this.deps.activeTurnsBySessionId, threadId) !== null ||
        terminals.backgroundTerminals(threadId).length > 0
      ) {
        continue;
      }
      terminals.unhold(threadId);
      const target =
        threadId === session.threadId
          ? session
          : this.resolveRuntimeStreamEventSessionOwner(threadId, runtimeId)?.targetSession;
      if (!target || this.isWaitingForGoalTurn(target)) continue;
      this.setSessionLiveStatus(target, { classification: "idle" });
      this.emitSessionEventForSession(target, {
        type: "session_idle",
        externalSessionId: threadId,
        timestamp,
      });
    }
  }

  /** The session has no running turn and waits for the goal turn that Codex starts by itself. */
  isWaitingForGoalTurn(session: CodexSessionState): boolean {
    return (
      this.goalState.isWaitingForGoalTurn(session.runtimeId, session.threadId) &&
      runningTurnOf(this.deps.activeTurnsBySessionId, session.threadId) === null
    );
  }

  /**
   * After Codex accepts a goal that starts work, the session reports running work until Codex
   * starts the goal turn or the goal stops being active.
   */
  waitForGoalTurn(session: CodexSessionState): void {
    if (!this.isRetainedSession(session)) return;
    if (runningTurnOf(this.deps.activeTurnsBySessionId, session.threadId)) return;
    this.markWaitingForGoalTurn(session);
  }

  private markWaitingForGoalTurn(session: CodexSessionState): void {
    this.goalState.waitForGoalTurn(session.runtimeId, session.threadId);
    this.setSessionLiveStatus(session, { classification: "running" });
  }

  /** Ends the wait for a goal turn, for example before Stop. */
  stopWaitingForGoalTurn(session: CodexSessionState): void {
    if (this.goalState.stopWaiting(session.runtimeId, session.threadId)) {
      this.markSnapshotChanged(session.runtimeId, session.threadId);
    }
  }

  private continueGoalAfterTurn(session: CodexSessionState): boolean {
    if (!this.isRetainedSession(session)) return false;
    if (!this.goalState.isActive(session.runtimeId, session.threadId)) return false;
    this.markWaitingForGoalTurn(session);
    return true;
  }

  restoreResumedTurn(session: CodexSessionState, response: CodexAppServerThreadResumeResult): void {
    const { runtimeId, threadId } = session;
    const turn = response.initialTurnsPage?.data[0] ?? response.thread.turns.at(-1);
    const active = response.thread.status.type === "active";
    // Hold sends from the response until queued replay can bind the native turn.
    session.awaitingResumedTurn = active;
    if (!active || turn?.status !== "inProgress") return;
    const startedAtMs = turn.startedAt === null ? Date.now() : turn.startedAt * 1000;
    const restore = () => {
      // An earlier turn can complete in the queue before the snapshot is applied.
      session.awaitingResumedTurn = true;
      this.observeTurnStarted(session, turn.id, startedAtMs);
    };
    if (turn.itemsView !== "full") {
      restore();
      return;
    }
    // A full resume includes unfinished items instead of sending item/started for them.
    const generation = this.runtimeEventGenerationByRuntimeId.get(runtimeId);
    const { onRuntimeEventQueueFailure } = this.deps;
    if (!generation || !onRuntimeEventQueueFailure) return;
    const receivedAt = new Date().toISOString();
    const unfinished = turn.items.filter(
      (item) => item.startedAtMs != null && item.completedAtMs == null,
    );
    this.resumeReplay.flushBeforeSnapshot(threadId, turn.id, unfinished);
    this.enqueueLiveUpdate(runtimeId, () => {
      if (!this.isRetainedSession(session)) return;
      restore();
    });
    for (const item of unfinished) {
      this.enqueueRuntimeStreamEvent(
        {
          runtimeId,
          receivedAt,
          kind: "notification",
          message: codexAppServerConsumedRuntimeNotificationSchema.parse({
            method: "item/started",
            params: { threadId, turnId: turn.id, item, startedAtMs: item.startedAtMs },
          }),
        },
        generation,
        onRuntimeEventQueueFailure,
      );
    }
  }

  private observeTurnStarted(session: CodexSessionState, turnId: string, startedAtMs: number) {
    if (!this.isRetainedSession(session)) return;
    this.stopWaitingForGoalTurn(session);
    // A resumed turn can first appear in the replay of its unfinished items.
    if (
      !session.awaitingResumedTurn &&
      !this.goalState.isActive(session.runtimeId, session.threadId)
    )
      return;
    // A resume reports thread defaults. A turn-only model change can differ from them.
    const model = session.awaitingResumedTurn ? undefined : session.model;
    delete session.awaitingResumedTurn;
    if (this.deps.activeTurnsBySessionId.has(session.threadId)) return;
    const turn = createActiveCodexTurn(this.deps.activeTurnsBySessionId, session, model);
    turn.turnId = turnId;
    turn.startedAtMs = startedAtMs;
    if (model) this.modelByTurnKey.set(codexTurnKey(session.threadId, turnId), model);
    this.markSnapshotChanged(session.runtimeId, session.threadId);
  }

  /** Codex reports the goal of every loaded thread, also before its session registers. */
  private applyGoalNotification(
    runtimeId: string,
    notification: Extract<
      CodexNotificationRecord,
      { method: "thread/goal/updated" | "thread/goal/cleared" }
    >,
  ): void {
    const { threadId } = notification.params;
    this.goalState.apply(
      runtimeId,
      threadId,
      notification.method === "thread/goal/updated" ? notification.params.goal : null,
    );
    this.markSnapshotChanged(runtimeId, threadId);
    if (this.goalState.isActive(runtimeId, threadId)) return;
    if (!this.goalState.stopWaiting(runtimeId, threadId)) return;
    // Codex starts no further goal turn, so the waiting session becomes idle.
    const session = this.deps.sessions.get(threadId);
    if (!session || session.runtimeId !== runtimeId) return;
    if (runningTurnOf(this.deps.activeTurnsBySessionId, threadId)) return;
    if (this.settleIdle(session) === "held") return;
    this.publishSessionEvent(session, {
      type: "session_idle",
      externalSessionId: threadId,
      timestamp: notification.receivedAt,
    });
  }

  private isRetainedSession(session: CodexSessionState): boolean {
    return this.deps.sessions.get(session.threadId) === session;
  }

  private takeTurnMessageIds(session: CodexSessionState): string[] {
    const messageIds = this.turnMessageIdsByRuntimeId.get(session.runtimeId);
    const turnMessageIds = messageIds?.get(session.threadId) ?? [];
    messageIds?.delete(session.threadId);
    return turnMessageIds;
  }

  setSessionLiveStatus(session: CodexSessionState, liveStatus: CodexThreadStatusSnapshot): void {
    this.markSnapshotChanged(session.runtimeId, session.threadId);
    session.liveStatus = liveStatus;
    session.summary = {
      ...session.summary,
      status: agentSessionStatusFromActivity(liveStatus.classification),
    };
    this.deps.updateThreadStatus(session.runtimeId, session.threadId, liveStatus);
  }

  async continueTurnAfterPendingInput(activeTurn: ActiveCodexTurn): Promise<void> {
    const turnStartPromise = activeTurn.turnStartPromise;
    if (!turnStartPromise) {
      return;
    }
    try {
      await turnStartPromise;
    } catch (error) {
      if (this.deps.sessions.get(activeTurn.session.threadId) !== activeTurn.session) {
        return;
      }
      this.emitSessionError(activeTurn.session.threadId, error);
    }
  }

  expectUserMessageEcho(
    event: AcceptedAgentUserMessage,
    input: CodexUserInput[],
  ): CodexExpectedEcho {
    return expectCodexUserMessageEcho(this.streamingContext(), event, input);
  }

  emitUserMessage(event: AcceptedAgentUserMessage): AcceptedAgentUserMessage {
    return emitCodexUserMessage(this.streamingContext(), event);
  }

  private applyLearnedSubagentRoute(route: CodexSubagentRoute): void {
    const parentSession = this.deps.sessions.get(route.parentExternalSessionId);
    if (parentSession) parentSession.withoutSubagents = false;
    const runtimeId = route.runtimeId ?? parentSession?.runtimeId;
    if (runtimeId) {
      this.markSnapshotChanged(runtimeId, route.childExternalSessionId);
      for (const descendant of this.deps.subagents.descendantRoutesForParent(
        route.childExternalSessionId,
        runtimeId,
        () => true,
      )) {
        this.markSnapshotChanged(runtimeId, descendant.childExternalSessionId);
      }
    }
    try {
      this.applyRouteToPendingInput(route);
      this.subagentLifecycle.projectBufferedRoute(route);
    } catch (error) {
      this.emitSubagentRouteError(route, error);
    }
  }

  private applyRouteToPendingInput(route: CodexSubagentRoute): void {
    const parentSession = this.deps.sessions.get(route.parentExternalSessionId);
    if (route.runtimeId && parentSession && parentSession.runtimeId !== route.runtimeId) {
      this.emitCrossRuntimeRouteError(
        route.runtimeId,
        route.childExternalSessionId,
        parentSession.runtimeId,
        parentSession.threadId,
      );
      return;
    }
    const routed = this.deps.pendingInput.applyRouteToPendingInput(route);
    const activeTurn = this.deps.activeTurnsBySessionId.get(route.parentExternalSessionId);
    if (activeTurn && !activeTurn.isTurnSettled()) {
      this.deps.pendingInput.bindActiveTurn(route.parentExternalSessionId, activeTurn);
    }

    if (!parentSession) {
      return;
    }

    for (const entry of routed.approvals) {
      this.emitSessionEvent(route.parentExternalSessionId, {
        ...entry.request,
        type: "approval_required",
        externalSessionId: route.parentExternalSessionId,
        timestamp: new Date().toISOString(),
        ...codexSubagentRouteEventFields(route),
      });
    }

    for (const entry of routed.questions) {
      this.emitSessionEvent(route.parentExternalSessionId, {
        ...entry.request,
        type: "question_required",
        externalSessionId: route.parentExternalSessionId,
        timestamp: new Date().toISOString(),
        ...codexSubagentRouteEventFields(route),
      });
    }
  }

  private emitSubagentRouteError(route: CodexSubagentRoute, cause: unknown): void {
    const externalSessionId = this.deps.sessions.get(route.parentExternalSessionId)
      ? route.parentExternalSessionId
      : this.deps.sessions.get(route.childExternalSessionId)
        ? route.childExternalSessionId
        : null;
    if (!externalSessionId) {
      return;
    }
    this.emitSessionError(externalSessionId, cause);
  }

  private prepareRuntimeStreamEvent(
    event: CodexRuntimeStreamEvent,
  ): CodexRuntimeStreamEventSessionOwner | undefined {
    const notification =
      event.kind === "notification" ? { ...event.message, receivedAt: event.receivedAt } : null;
    if (notification) {
      this.observeCatalogInvalidation(event.runtimeId, notification);
    }
    if (this.assetEvents.observe(event)) return;
    if (notification?.method === "account/rateLimits/updated") {
      this.rateLimitsByRuntimeId.set(event.runtimeId, notification.params.rateLimits);
      return;
    }
    if (
      notification?.method === "thread/goal/updated" ||
      notification?.method === "thread/goal/cleared"
    ) {
      this.applyGoalNotification(event.runtimeId, notification);
      return;
    }
    const threadId = threadIdFromRuntimeStreamEvent(event);
    if (threadId && this.textAnswers.observe(event, threadId)) return;
    if (notification?.method === "thread/tokenUsage/updated") {
      this.contextUsage.observeNotification(event.runtimeId, notification);
      this.markSnapshotChanged(event.runtimeId, notification.params.threadId);
    }
    const isServerRequest = isServerRequestStreamEvent(event);
    if (!threadId) {
      if (isServerRequest && event.kind !== "fault") {
        this.emitUnroutableRuntimeServerRequest(event.runtimeId);
      }
      return;
    }
    if (isServerRequest || notification?.method === "serverRequest/resolved") {
      this.markSnapshotChanged(event.runtimeId, threadId);
    }
    if (
      notification?.method === "item/completed" &&
      notification.params.item.type === "agentMessage" &&
      parseCodexAsyncQuestionItem(notification.params.item).kind === "question"
    ) {
      this.markSnapshotChanged(event.runtimeId, threadId);
    }
    if (notification?.method === "serverRequest/resolved") {
      this.handleServerRequestResolvedNotification(event.runtimeId, notification);
      return;
    }
    // Codex drops the pending requests of a thread without a notice when a turn starts, and those
    // of a turn when it ends.
    if (notification?.method === "turn/started" || notification?.method === "turn/completed") {
      const endedTurnId =
        notification.method === "turn/completed" ? notification.params.turn.id : undefined;
      const dropped = this.deps.pendingInput.nativeRequestsOfThread(
        event.runtimeId,
        threadId,
        endedTurnId,
      );
      if (dropped.length > 0) this.markSnapshotChanged(event.runtimeId, threadId);
      for (const request of dropped)
        this.resolvePendingServerRequest(threadId, request.id, event.runtimeId);
    }
    const session = this.deps.sessions.get(threadId);
    if (session && session.runtimeId !== event.runtimeId) {
      if (isServerRequest) {
        throw new Error(
          `Cannot route Codex server request for thread '${threadId}' from runtime '${event.runtimeId}' because the session belongs to runtime '${session.runtimeId}'.`,
        );
      }
      return;
    }
    if (notification) {
      this.subagentLifecycle.projectNotification(event.runtimeId, notification);
    }
    const owner = this.resolveRuntimeStreamEventSessionOwner(threadId, event.runtimeId);
    if (!owner) {
      if (isServerRequest) {
        throw new Error(
          `Cannot route Codex server request for thread '${threadId}' because no retained same-runtime session exists.`,
        );
      }
      return;
    }
    if (notification?.method === "item/commandExecution/outputDelta") {
      // Codex sends output in many small chunks. A chunk only adds to the running output, which
      // the buffer shows at its interval, so it skips the event mappers.
      this.liveItemUpdates.append(
        { runtimeId: event.runtimeId, threadId, turnId: notification.params.turnId },
        notification.params.itemId,
        notification.params.delta,
      );
      return;
    }
    if (notification?.method === "turn/diff/updated") {
      this.rememberSessionDiff(
        event.runtimeId,
        notification.params.threadId,
        notification.params.turnId,
        notification.params.diff,
      );
    } else if (notification?.method === "turn/started") {
      this.rememberSessionDiff(
        event.runtimeId,
        notification.params.threadId,
        notification.params.turn.id,
        "",
      );
    }
    return owner;
  }

  private rememberSessionDiff(
    runtimeId: string,
    threadId: string,
    turnId: string,
    diff: string,
  ): void {
    let threadDiffs = this.threadDiffsByRuntimeId.get(runtimeId);
    if (!threadDiffs) {
      threadDiffs = new Map();
      this.threadDiffsByRuntimeId.set(runtimeId, threadDiffs);
    }
    const threadDiff = threadDiffs.get(threadId) ?? {
      latestTurnId: turnId,
      byTurnId: new Map<string, string>(),
    };
    threadDiff.latestTurnId = turnId;
    threadDiff.byTurnId.set(turnId, diff);
    threadDiffs.set(threadId, threadDiff);
  }

  private clearSessionDiffs(threadId: string, runtimeId?: string): void {
    const runtimeIds = runtimeId ? [runtimeId] : [...this.threadDiffsByRuntimeId.keys()];
    for (const currentRuntimeId of runtimeIds) {
      const threadDiffs = this.threadDiffsByRuntimeId.get(currentRuntimeId);
      threadDiffs?.delete(threadId);
      if (threadDiffs?.size === 0) {
        this.threadDiffsByRuntimeId.delete(currentRuntimeId);
      }
    }
  }

  private handleServerRequestResolvedNotification(
    runtimeId: string,
    notification: Extract<CodexNotificationRecord, { method: "serverRequest/resolved" }>,
  ): void {
    this.resolvePendingServerRequest(
      notification.params.threadId,
      notification.params.requestId,
      runtimeId,
    );
  }

  private resolvePendingServerRequest(
    threadId: string,
    requestId: CodexAppServerRequestId,
    runtimeId?: string,
  ): boolean {
    if (!runtimeId) {
      return false;
    }
    const pending = this.deps.pendingInput.nativeRequest(runtimeId, threadId, requestId);
    if (!pending) {
      return false;
    }
    const { entry } = pending;
    const route = entry.route ?? this.deps.subagents.routeForChild(threadId, entry.runtimeId);
    const eventBase: {
      externalSessionId: string;
      timestamp: string;
      requestId: string;
      requestInstanceId?: string;
    } & ReturnType<typeof codexSubagentRouteEventFields> = {
      externalSessionId: threadId,
      timestamp: new Date().toISOString(),
      requestId: entry.request.requestId,
      ...codexSubagentRouteEventFields(route),
    };
    if (entry.request.requestInstanceId) {
      eventBase.requestInstanceId = entry.request.requestInstanceId;
    }
    const activeTurn =
      pending.kind === "approval"
        ? this.deps.pendingInput.resolveApproval(entry.request.requestId, entry.runtimeId)
        : this.deps.pendingInput.resolveQuestion(entry.request.requestId, entry.runtimeId);
    const type = pending.kind === "approval" ? "approval_resolved" : "question_resolved";
    const owner = this.resolveRuntimeStreamEventSessionOwner(threadId, runtimeId);
    if (owner) {
      if (type === "approval_resolved") {
        this.emitRoutedRequestEvent(owner.targetSession, {
          ...eventBase,
          type: "approval_resolved",
        });
      } else {
        this.emitRoutedRequestEvent(owner.targetSession, {
          ...eventBase,
          type: "question_resolved",
        });
      }
    }
    if (activeTurn && !activeTurn.isTurnSettled()) {
      void this.continueTurnAfterPendingInput(activeTurn);
    }
    this.forgetHandledServerRequest(entry.runtimeId, entry.threadId, requestId);
    return true;
  }

  private emitRuntimeStreamEventError(
    event: CodexRuntimeStreamEvent,
    cause: unknown,
    owner: CodexRuntimeStreamEventSessionOwner | undefined,
  ): void {
    const threadId = threadIdFromRuntimeStreamEvent(event);
    if (!threadId) {
      if (isServerRequestStreamEvent(event)) {
        this.emitUnroutableRuntimeServerRequest(event.runtimeId, this.errorMessage(cause));
      }
      return;
    }
    if (owner) {
      this.emitRuntimeSessionFailure(owner.targetSession, cause);
    }
  }

  private runtimeStreamEventSessionOwner(
    event: CodexRuntimeStreamEvent,
  ): CodexRuntimeStreamEventSessionOwner | undefined {
    const threadId = threadIdFromRuntimeStreamEvent(event);
    if (!threadId) {
      return undefined;
    }
    return this.resolveRuntimeStreamEventSessionOwner(threadId, event.runtimeId);
  }

  private retainedRuntimeStreamEventOwner(
    owner: CodexRuntimeStreamEventSessionOwner,
  ): CodexRuntimeStreamEventSessionOwner | undefined {
    return this.deps.sessions.get(owner.retainedSession.threadId) === owner.retainedSession
      ? owner
      : undefined;
  }

  private runtimeStreamEventCanDeliver(
    runtimeId: string,
    generation: symbol,
    owner: CodexRuntimeStreamEventSessionOwner | undefined,
  ): boolean {
    if (this.runtimeEventGenerationByRuntimeId.get(runtimeId) !== generation) {
      return false;
    }
    return !owner || this.retainedRuntimeStreamEventOwner(owner) !== undefined;
  }

  private resolveRuntimeStreamEventSessionOwner(
    targetExternalSessionId: string,
    runtimeId: string,
  ): CodexRuntimeStreamEventSessionOwner | undefined {
    const owner = findRetainedSessionOwner({
      sessions: this.deps.sessions,
      subagents: this.deps.subagents,
      runtimeId,
      threadId: targetExternalSessionId,
    });
    if (!owner) {
      return undefined;
    }
    return {
      retainedSession: owner.retainedSession,
      targetSession: owner.route
        ? routedSession(owner.retainedSession, targetExternalSessionId)
        : owner.retainedSession,
    };
  }

  private emitCrossRuntimeRouteError(
    runtimeId: string,
    threadId: string,
    ownerRuntimeId: string,
    targetExternalSessionId?: string,
  ): void {
    if (!targetExternalSessionId) {
      return;
    }
    this.emitSessionError(
      targetExternalSessionId,
      `Cannot route Codex server request for thread '${threadId}' because the known session or subagent route belongs to runtime '${ownerRuntimeId}', not '${runtimeId}'.`,
    );
  }

  private emitUnroutableRuntimeServerRequest(
    runtimeId: string,
    message = "Cannot route Codex app-server request because it is missing a thread identifier.",
  ): void {
    for (const session of this.deps.sessions.values()) {
      if (session.runtimeId !== runtimeId) {
        continue;
      }
      this.emitRuntimeSessionFailure(session, message);
    }
  }

  private loadDiscoveredSubagentProfile(
    owner: CodexRuntimeStreamEventSessionOwner,
    event: Extract<CodexRuntimeStreamEvent, { kind: "notification" }>,
  ): Promise<CodexSubagentProfile> | undefined {
    if (event.message.method !== "item/completed") return;
    const item = event.message.params.item;
    if (item.type !== "subAgentActivity" || item.kind !== "started") return;
    const reads =
      this.subagentProfileReads.get(owner.retainedSession) ??
      new Map<string, Promise<CodexSubagentProfile>>();
    const existing = reads.get(item.agentThreadId);
    if (existing) return existing;
    const read = this.deps.readSubagentProfile(event.runtimeId, item.agentThreadId, {
      parentThreadId: owner.targetSession.threadId,
      workingDirectory: owner.targetSession.workingDirectory,
    });
    reads.set(item.agentThreadId, read);
    this.subagentProfileReads.set(owner.retainedSession, reads);
    return read;
  }

  private async processRuntimeStreamEventForSession(
    owner: CodexRuntimeStreamEventSessionOwner,
    event: CodexRuntimeStreamEvent,
  ): Promise<void> {
    if (event.kind === "fault") {
      throw new Error(event.message);
    }
    if (event.kind === "notification") {
      if (event.message.method === "item/autoApprovalReview/completed") {
        await this.deniedActions.applyAutoApprovalReview(
          owner.targetSession,
          event.message.params,
          event.receivedAt,
        );
        return;
      }
      const generation = this.runtimeEventGenerationByRuntimeId.get(event.runtimeId);
      const subagentRead = this.loadDiscoveredSubagentProfile(owner, event);
      const subagentProfile = subagentRead ? await subagentRead : undefined;
      if (
        this.runtimeEventGenerationByRuntimeId.get(event.runtimeId) !== generation ||
        this.deps.sessions.get(owner.retainedSession.threadId) !== owner.retainedSession
      )
        return;
      const preparedImage = await this.liveImages.prepare(
        event.runtimeId,
        owner.retainedSession.threadId,
        event.message,
      );
      if (
        preparedImage === null ||
        this.runtimeEventGenerationByRuntimeId.get(event.runtimeId) !== generation ||
        this.resolveRuntimeStreamEventSessionOwner(owner.targetSession.threadId, event.runtimeId)
          ?.retainedSession !== owner.retainedSession
      )
        return;
      const context = this.streamingContext(owner.targetSession);
      if (subagentProfile) context.subagentProfile = subagentProfile;
      await handleCodexPendingNotifications(
        context,
        owner.targetSession,
        [{ ...event.message, receivedAt: event.receivedAt }],
        preparedImage,
      );
      return;
    }
    await this.processServerRequestsForSession(owner.retainedSession, [
      serverRequestFromRuntimeEvent(event, owner.retainedSession, owner.targetSession),
    ]);
  }

  private async processServerRequestsForSession(
    session: CodexSessionState,
    requests: CodexServerRequestEnvelope[],
    handledRequestKeysOverride?: Set<string>,
  ): Promise<boolean> {
    const activeTurn = this.deps.activeTurnsBySessionId.get(session.threadId);
    let hasPendingInput = false;
    const requestsByOwnerThreadId = new Map<string, CodexServerRequestEnvelope[]>();
    for (const request of requests) {
      const ownerThreadId = codexServerRequestThreadId(request.request) ?? session.threadId;
      const ownerRequests = requestsByOwnerThreadId.get(ownerThreadId) ?? [];
      ownerRequests.push(request);
      requestsByOwnerThreadId.set(ownerThreadId, ownerRequests);
    }
    for (const [ownerThreadId, ownerRequests] of requestsByOwnerThreadId) {
      const handledRequestKeysByThreadId =
        this.handledStreamRequestKeysByRuntimeId.get(session.runtimeId) ?? new Map();
      const existingHandledRequestKeys = handledRequestKeysByThreadId.get(ownerThreadId);
      const handledRequestKeys =
        existingHandledRequestKeys ??
        (ownerThreadId === session.threadId
          ? (handledRequestKeysOverride ?? activeTurn?.handledRequestKeys)
          : undefined) ??
        new Set<string>();
      handledRequestKeysByThreadId.set(ownerThreadId, handledRequestKeys);
      this.handledStreamRequestKeysByRuntimeId.set(session.runtimeId, handledRequestKeysByThreadId);
      hasPendingInput =
        (await this.handleServerRequests(handledRequestKeys, ownerRequests)) || hasPendingInput;
    }
    if (hasPendingInput && activeTurn && !activeTurn.isTurnSettled()) {
      this.bindPendingInputToActiveTurn(session.threadId, activeTurn);
    }
    return hasPendingInput;
  }

  private clearHandledStreamRequestKeys(externalSessionId: string, runtimeId?: string): void {
    const runtimeIds = runtimeId
      ? [runtimeId]
      : [...this.handledStreamRequestKeysByRuntimeId.keys()];
    for (const currentRuntimeId of runtimeIds) {
      const handledRequestKeysByThreadId =
        this.handledStreamRequestKeysByRuntimeId.get(currentRuntimeId);
      handledRequestKeysByThreadId?.delete(externalSessionId);
      if (handledRequestKeysByThreadId?.size === 0) {
        this.handledStreamRequestKeysByRuntimeId.delete(currentRuntimeId);
      }
    }
  }

  private observeCatalogInvalidation(
    runtimeId: string,
    notification: CodexRuntimeNotification,
  ): void {
    if (notification.method !== "skills/changed") {
      return;
    }
    const mutation = this.activeMutationByRuntimeId.get(runtimeId);
    if (mutation) {
      mutation.catalogInvalidated = true;
    }
  }

  private async handleServerRequests(
    handledRequestKeys: Set<string>,
    requests: CodexServerRequestEnvelope[],
  ): Promise<boolean> {
    let hasPendingInput = false;
    for (const { request, receivedAt, retainedSession, targetSession } of requests) {
      hasPendingInput =
        (await this.handleServerRequest(
          retainedSession,
          targetSession,
          request,
          handledRequestKeys,
          receivedAtMsFromRuntimeStreamEvent(receivedAt),
        )) || hasPendingInput;
    }
    return hasPendingInput;
  }

  private streamingContext(scopedSession?: CodexSessionState): CodexStreamingContext {
    return {
      liveItemUpdates: this.liveItemUpdates,
      activeTurnsBySessionId: this.deps.activeTurnsBySessionId,
      syntheticUserMessageEchoesByThreadId: this.syntheticUserMessageEchoesByThreadId,
      completedAgentMessagesByTurnKey: this.completedAgentMessagesByTurnKey,
      tokenUsageByTurnKey: this.tokenUsageByTurnKey,
      modelByTurnKey: this.modelByTurnKey,
      latestTodosBySessionId: this.latestTodosBySessionId,
      eventMapperPipeline: this.eventMapperPipeline,
      asyncQuestions: this.deps.asyncQuestions,
      runtimeIdForThread: (threadId) => {
        if (scopedSession) {
          return scopedSession.runtimeId;
        }
        const directSession = this.deps.sessions.get(threadId);
        if (directSession) {
          return directSession.runtimeId;
        }
        for (const session of this.deps.sessions.values()) {
          if (this.deps.subagents.routeForChild(threadId, session.runtimeId)) {
            return session.runtimeId;
          }
        }
        return undefined;
      },
      startImageGenerationTurn: (session, turnId, timestamp) => {
        this.imageGenerations.startTurn(session.runtimeId, session.threadId, turnId, timestamp);
        this.emitSessionEventForSession(session, {
          type: "image_generation_turn_started",
          externalSessionId: session.threadId,
          timestamp,
          turnId,
        });
      },
      settleImageGenerations: (session, end) => this.settleImageGenerations(session, end),
      recordStartedItemTimestamp: (runtimeId, threadId, itemId, startedAtMs) =>
        this.recordStartedItemTimestamp(runtimeId, threadId, itemId, startedAtMs),
      takeStartedItemTimestamp: (runtimeId, threadId, itemId) =>
        this.takeStartedItemTimestamp(runtimeId, threadId, itemId),
      markSnapshotChanged: (runtimeId, threadId) => this.markSnapshotChanged(runtimeId, threadId),
      emitSessionEvent: (externalSessionId, event) => {
        if (scopedSession?.threadId === externalSessionId) {
          this.emitSessionEventForSession(scopedSession, event);
          return;
        }
        this.emitSessionEvent(externalSessionId, event);
      },
      bindActiveTurnId: (activeTurn, turnId, startedAtMs) =>
        this.bindActiveTurnId(activeTurn, turnId, startedAtMs),
      setSessionLiveStatus: (session, liveStatus) => this.setSessionLiveStatus(session, liveStatus),
      continueGoalAfterTurn: (session) => this.continueGoalAfterTurn(session),
      latestRateLimits: (runtimeId) => this.rateLimitsByRuntimeId.get(runtimeId),
      isWaitingForGoalTurn: (session) => this.isWaitingForGoalTurn(session),
      stopWaitingForGoalTurn: (session) => this.stopWaitingForGoalTurn(session),
      observeTurnStarted: (session, turnId, startedAtMs) =>
        this.observeTurnStarted(session, turnId, startedAtMs),
      observeTurnEnded: ({ runtimeId, threadId }, turnId) =>
        this.turnEnds.observe(runtimeId, threadId, turnId),
      takeTurnMessageIds: (session) => this.takeTurnMessageIds(session),
      backgroundTerminals: (runtimeId) => this.backgroundTerminals(runtimeId),
      endTurnCommands: (session, turnId) => this.endTurnCommands(session, turnId),
      settleIdle: (session) => this.settleIdle(session),
      hasBackgroundWork: (runtimeId, threadId) => this.hasBackgroundWork(runtimeId, threadId),
      startForegroundTurn: (session, turnId) => this.startForegroundTurn(session, turnId),
      isSupersededTurn: (session, turnId) =>
        this.backgroundTerminals(session.runtimeId).isSupersededTurn(session.threadId, turnId),
      endBackgroundTerminal: (session, timestamp) => this.endBackgroundTerminal(session, timestamp),
      failUnlinkedSubagentSpawns: (parentThreadId, runtimeId, error) =>
        this.deps.subagents.failUnlinkedSpawnsForParent(parentThreadId, runtimeId, error),
    };
  }

  private recordStartedItemTimestamp(
    runtimeId: string,
    threadId: string,
    itemId: string,
    startedAtMs: number,
  ): void {
    let timestampsByThreadId = this.startedItemTimestampsByRuntimeId.get(runtimeId);
    if (!timestampsByThreadId) {
      timestampsByThreadId = new Map();
      this.startedItemTimestampsByRuntimeId.set(runtimeId, timestampsByThreadId);
    }
    let timestampsByItemId = timestampsByThreadId.get(threadId);
    if (!timestampsByItemId) {
      timestampsByItemId = new Map();
      timestampsByThreadId.set(threadId, timestampsByItemId);
    }
    timestampsByItemId.set(itemId, startedAtMs);
  }

  private takeStartedItemTimestamp(
    runtimeId: string,
    threadId: string,
    itemId: string,
  ): number | undefined {
    const timestampsByThreadId = this.startedItemTimestampsByRuntimeId.get(runtimeId);
    const timestampsByItemId = timestampsByThreadId?.get(threadId);
    const startedAtMs = timestampsByItemId?.get(itemId);
    if (!timestampsByItemId?.delete(itemId)) {
      return undefined;
    }
    if (timestampsByItemId.size === 0) {
      timestampsByThreadId?.delete(threadId);
    }
    if (timestampsByThreadId?.size === 0) {
      this.startedItemTimestampsByRuntimeId.delete(runtimeId);
    }
    return startedAtMs;
  }

  private clearStartedItemTimestampsForSession(runtimeId: string, threadId: string): void {
    const timestampsByThreadId = this.startedItemTimestampsByRuntimeId.get(runtimeId);
    timestampsByThreadId?.delete(threadId);
    if (timestampsByThreadId?.size === 0) {
      this.startedItemTimestampsByRuntimeId.delete(runtimeId);
    }
  }

  private clearStartedItemTimestampsForRuntime(runtimeId: string): void {
    this.startedItemTimestampsByRuntimeId.delete(runtimeId);
  }

  private async handleServerRequest(
    session: CodexSessionState,
    targetSession: CodexSessionState,
    rawRequest: CodexServerRequestRecord,
    handledRequestKeys: Set<string>,
    requestReceivedAtMs?: number,
  ): Promise<boolean> {
    return handleCodexServerRequest(
      this.serverRequestContext(),
      session,
      rawRequest,
      handledRequestKeys,
      requestReceivedAtMs,
      targetSession,
    );
  }

  private serverRequestContext(): CodexServerRequestHandlerContext {
    const respondServerRequest = this.deps.respondServerRequest;
    if (!respondServerRequest) {
      throw new Error(
        "Cannot handle Codex live input because server-request replies are unavailable.",
      );
    }
    return {
      respondServerRequest,
      resolveWorkflowRolePolicy: this.deps.resolveWorkflowRolePolicy,
      pendingInput: this.deps.pendingInput,
      activeTurnsBySessionId: this.deps.activeTurnsBySessionId,
      subagents: this.deps.subagents,
      sessionForThreadId: (threadId) => this.deps.sessions.get(threadId),
      bindActiveTurnId: (activeTurn, turnId, startedAtMs) =>
        this.bindActiveTurnId(activeTurn, turnId, startedAtMs),
      emitSessionEvent: (externalSessionId, event) =>
        this.emitSessionEvent(externalSessionId, event),
      emitRetainedSessionFailure: (session, message) => {
        if (this.deps.sessions.get(session.threadId) === session) {
          this.emitRuntimeSessionFailure(session, message);
        }
      },
      emitRoutedRequestEvent: (eventTargetSession, event) =>
        this.emitRoutedRequestEvent(eventTargetSession, event),
    };
  }

  private emitRoutedRequestEvent(targetSession: CodexSessionState, event: AgentEvent): void {
    const immediateRoute = this.deps.subagents.routeForChild(
      targetSession.threadId,
      targetSession.runtimeId,
    );
    const retainedTarget = this.deps.sessions.get(targetSession.threadId);
    const retainedParent = immediateRoute
      ? this.deps.sessions.get(immediateRoute.parentExternalSessionId)
      : undefined;
    const parentInTargetRuntime =
      retainedParent?.runtimeId === targetSession.runtimeId ? retainedParent : undefined;

    if (retainedTarget) {
      this.emitSessionEventForSession(retainedTarget, event);
    }
    if (parentInTargetRuntime && parentInTargetRuntime !== retainedTarget) {
      this.emitSessionEventForSession(parentInTargetRuntime, {
        ...event,
        externalSessionId: parentInTargetRuntime.threadId,
      });
    }
    if (!retainedTarget && !parentInTargetRuntime) {
      this.emitSessionEventForSession(targetSession, event);
    }
  }

  private emitSessionError(externalSessionId: string, cause: unknown): void {
    const session = this.deps.sessions.get(externalSessionId);
    if (!session) {
      return;
    }
    this.emitRuntimeSessionFailure(session, cause);
  }

  private emitRuntimeSessionFailure(session: CodexSessionState, cause: unknown): void {
    // Runtime/request failures affect the session. Streaming settles turn failures by turn ID.
    this.settleImageGenerations(session, { scope: "session", reason: "runtime_failure" });
    this.emitSessionEventForSession(session, {
      type: "session_error",
      externalSessionId: session.threadId,
      timestamp: new Date().toISOString(),
      message: this.errorMessage(cause),
    });
  }

  private errorMessage(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
  }

  private emitSessionEvent(externalSessionId: string, event: AgentEvent): void {
    const session = this.deps.sessions.get(externalSessionId);
    if (!session) {
      throw new Error(
        `Cannot emit Codex session event for missing session '${externalSessionId}'.`,
      );
    }
    this.emitSessionEventForSession(session, event);
  }

  prepareImageHistory(runtimeId: string, threadId: string) {
    return this.imageGenerations.prepareHistory(runtimeId, threadId);
  }

  /** Routed children can receive images without a local session. Resolve their owner before removing routes. */
  settleGeneratedImages(runtimeId: string, sessionRef?: SessionRef): AgentEvent[] {
    const root = sessionRef
      ? this.resolveRuntimeStreamEventSessionOwner(sessionRef.externalSessionId, runtimeId)
          ?.targetSession
      : undefined;
    if (
      sessionRef &&
      (!root ||
        root.runnerId !== sessionRef.runnerId ||
        root.workspaceId !== sessionRef.workspaceId ||
        root.workingDirectory !== sessionRef.workingDirectory)
    )
      return [];
    const roots = root ? [root] : [...this.deps.sessions.values()];
    const targets = new Map<string, CodexSessionState>();
    for (const session of roots) {
      if (session.runtimeId !== runtimeId) continue;
      targets.set(session.threadId, session);
      const descendants = this.deps.subagents.descendantRoutesForParent(
        session.threadId,
        runtimeId,
        (route) => {
          const child = this.deps.sessions.get(route.childExternalSessionId);
          return (
            !child || (child.runtimeId === runtimeId && child.contextOwnerThreadId !== undefined)
          );
        },
      );
      for (const route of descendants) {
        const child = this.resolveRuntimeStreamEventSessionOwner(
          route.childExternalSessionId,
          runtimeId,
        )?.targetSession;
        if (
          child &&
          child.runnerId === session.runnerId &&
          child.workspaceId === session.workspaceId &&
          child.workingDirectory === session.workingDirectory
        )
          targets.set(child.threadId, child);
      }
    }
    return [...targets.values()].flatMap((session) =>
      this.settleImageGenerations(session, {
        scope: "session",
        reason: sessionRef ? "turn_ended" : "runtime_failure",
      }),
    );
  }

  settleImageGenerations(session: CodexSessionState, end: CodexImageGenerationEnd): AgentEvent[] {
    const timestamp = end.timestamp ?? new Date().toISOString();
    const parts = this.imageGenerations.settle(session.runtimeId, session.threadId, end, timestamp);
    if (parts === null) return [];
    const settlement: AgentEvent = {
      type: "image_generation_settled",
      externalSessionId: session.threadId,
      timestamp,
      reason: end.reason,
    };
    if (end.scope === "turn") settlement.turnId = end.turnId;
    const events = [this.publishSessionEvent(session, settlement)];
    for (const part of parts) {
      const event: AgentEvent = {
        type: "assistant_part",
        externalSessionId: session.threadId,
        timestamp,
        part,
      };
      events.push(this.publishSessionEvent(session, event));
    }
    return events;
  }

  private emitSessionEventForSession(session: CodexSessionState, event: AgentEvent): void {
    const imageEvent =
      event.type === "assistant_part" && event.part.kind === "image_generation"
        ? {
            ...event,
            part: this.imageGenerations.upsert(
              session.runtimeId,
              session.threadId,
              event.part,
              event.timestamp,
            ),
          }
        : event;
    this.publishSessionEvent(session, imageEvent);
  }

  private publishSessionEvent(session: CodexSessionState, event: AgentEvent): AgentEvent {
    const part =
      event.type === "assistant_part" && event.part.kind === "tool"
        ? this.deniedActions.decorate(session.runtimeId, session.threadId, event.part)
        : undefined;
    const sessionEvent = this.deps.sessionEvents.publish(
      session,
      event.type === "assistant_part" && part !== undefined && part !== event.part
        ? { ...event, part }
        : event,
    );
    if (sessionEvent.type === "user_message" && this.isRetainedSession(session)) {
      let messageIds = this.turnMessageIdsByRuntimeId.get(session.runtimeId);
      if (!messageIds) {
        messageIds = new Map();
        this.turnMessageIdsByRuntimeId.set(session.runtimeId, messageIds);
      }
      messageIds.set(session.threadId, [
        ...(messageIds.get(session.threadId) ?? []),
        sessionEvent.messageId,
      ]);
    }
    if (isAgentSessionTranscriptEventType(sessionEvent.type)) {
      this.activeMutationByRuntimeId
        .get(session.runtimeId)
        ?.transcriptEvents.push(agentSessionTranscriptEventSchema.parse(sessionEvent));
    }
    return sessionEvent;
  }

  private markSnapshotChanged(runtimeId: string, threadId: string): void {
    this.activeMutationByRuntimeId.get(runtimeId)?.changedSessionIds.add(threadId);
  }

  private clearTurnScopedMap<T>(map: Map<string, T>, externalSessionId: string): void {
    const turnKeyPrefix = `${externalSessionId}:`;
    for (const turnKey of map.keys()) {
      if (turnKey.startsWith(turnKeyPrefix)) {
        map.delete(turnKey);
      }
    }
  }
}

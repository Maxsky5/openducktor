import { policyNoticeEvent } from "./antigravity-live-change";
import { requestRoutineApproval } from "./antigravity-routine-approval";
import type { RoutineApprovals } from "../../ports/routine-approvals-port";
import { randomUUID } from "node:crypto";
import {
  methods,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import {
  type AgentSessionContextUsage,
  type AgentSessionLivePendingApprovalRequest,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type RuntimeSessionScope,
  type AgentSessionTranscriptEvent,
  GOAL_SLASH_COMMAND,
  type RuntimeApprovalReplyOutcome,
  type SlashCommandCatalog,
} from "@openducktor/contracts";
import {
  type AcceptedAgentUserMessage,
  type AgentEvent,
  type AgentModelSelection,
  type AgentSessionGoalCommand,
  type AgentSessionHistoryMessage,
  type AgentSessionSummary,
  classifyAgentSessionActivity,
  setSnapshotBackgroundWork,
  toClientRepositoryScope,
} from "@openducktor/core";
import {
  historyTail,
  withSystemPromptHistoryMessage,
} from "../agent-sessions/system-prompt-history-message";
import type { AntigravityAgentConnection } from "./antigravity-agent-connection";
import { AntigravityBackgroundCommands } from "./antigravity-background-commands";
import { ANTIGRAVITY_GOAL_STOP_MESSAGE, toAntigravityGoalSnapshot } from "./antigravity-goal";
import {
  type AntigravityLivePublisher,
  type AntigravityPublishOptions,
  toTranscriptEvents,
} from "./antigravity-live-change";

import {
  toAntigravityPermissionResponse,
  AntigravityPendingRequests,
  decideAntigravityPermission,
  rejectAntigravityPermission,
  toAntigravityQuestionForm,
} from "./antigravity-pending-input";

import {
  type AntigravitySessionApprovals,
  setAntigravitySessionMode,
} from "./antigravity-session-mode";
import { AntigravitySessionModel } from "./antigravity-session-model";
import {
  changesAntigravitySnapshot,
  isAntigravityTurnContent,
  toAntigravitySlashCommandCatalog,
} from "./antigravity-session-updates";
import type { AntigravityTranscript } from "./antigravity-transcript";
import { type AntigravitySendInput, AntigravityTurns } from "./antigravity-turn";
import { AntigravityContextUse } from "./antigravity-context-use";
import { AntigravityPromptSuggestion } from "./antigravity-prompt-suggestion";

/** The identity and setup values of a session that the runtime opens. */
export type AntigravityLiveSessionInput = {
  readonly ref: AgentSessionLiveRef;
  readonly sessionScope: RuntimeSessionScope;
  readonly systemPrompt: string;
  readonly title: string;
  readonly startedAt: string;
  readonly callerBindingId: string;
  readonly readOnly: boolean;
  readonly approvals: AntigravitySessionApprovals;
  readonly transcript: AntigravityTranscript;
};

/**
 * The live state of one session that the shared `agy acp` process holds: its transcript, model,
 * running turn, and pending input. It answers the native requests of the session and publishes
 * each change in order.
 */
export class AntigravityLiveSession {
  readonly ref: AgentSessionLiveRef;
  readonly callerBindingId: string;
  readonly model: AntigravitySessionModel;
  /**
   * True during the setup: `session/load` replays the transcript, or the saved model applies. The
   * session stays out of the live state until the setup publish admits it.
   */
  loading = true;
  private readonly sessionScope: RuntimeSessionScope;
  private readonly startedAt: string;
  private readonly systemPrompt: string;
  private readonly readOnly: boolean;
  private readonly approvals: AntigravitySessionApprovals;
  private readonly transcript: AntigravityTranscript;
  private title: string;
  /** The last command list of the session. The setup publish sends it. */
  private latestSlashCommands: SlashCommandCatalog | null = null;
  private readonly usage = new AntigravityContextUse();
  private readonly pending = new AntigravityPendingRequests(() => this.publishInBackground([]));
  private readonly turns: AntigravityTurns;
  private readonly background = new AntigravityBackgroundCommands();
  /** True while the stop message of a goal clear runs, so the goal no longer shows as active. */
  private goalClearing = false;
  private readonly suggestion = new AntigravityPromptSuggestion();

  constructor(
    input: AntigravityLiveSessionInput,
    private readonly connection: AntigravityAgentConnection,
    private readonly publisher: AntigravityLivePublisher,
    private readonly routineApprovals: RoutineApprovals,
  ) {
    this.ref = input.ref;
    this.callerBindingId = input.callerBindingId;
    this.sessionScope = input.sessionScope;
    this.startedAt = input.startedAt;
    this.systemPrompt = input.systemPrompt;
    this.readOnly = input.readOnly;
    this.approvals = input.approvals;
    this.transcript = input.transcript;
    this.title = input.title;
    this.model = new AntigravitySessionModel(connection, input.ref.externalSessionId);
    this.turns = new AntigravityTurns({
      ref: input.ref,
      connection,
      transcript: input.transcript,
      model: this.model,
      publish: (events) => this.publishInBackground(events),
      cancelPendingInput: () => this.pending.cancelAll(),
      background: this.background,
    });
  }

  /**
   * True while the runtime holds the session with an open prompt or runs its background commands.
   * ACP has no status read.
   */
  get running(): boolean {
    return this.turns.running || this.background.active;
  }

  get forks() {
    return this.transcript.forks;
  }

  get contextUsage(): AgentSessionContextUsage | null {
    return this.usage.current;
  }

  waitForHandoffContext() {
    return this.usage.waitForHandoff();
  }

  snapshot(): AgentSessionLiveSnapshot {
    const pendingApprovals = this.pending.approvalRequests;
    const pendingQuestions = this.pending.questionRequests;
    const snapshot: AgentSessionLiveSnapshot = {
      ref: this.ref,
      activity: classifyAgentSessionActivity({
        runtimeActivity: this.running ? "running" : "idle",
        pendingApprovals,
        pendingQuestions,
      }),
      title: this.title,
      startedAt: this.startedAt,
      pendingApprovals,
      pendingQuestions,
      contextUsage: this.usage.current,
    };
    if (this.sessionScope.kind === "repository")
      snapshot.repositoryScope = toClientRepositoryScope(this.sessionScope);
    if (this.model.selection) snapshot.model = this.model.selection;
    const goal = toAntigravityGoalSnapshot(
      this.transcript.goals.goal,
      this.turns.running && !this.goalClearing,
    );
    if (goal) snapshot.goal = goal;
    if (this.background.active) {
      // The commands that outlived their turn keep the session running without a reply.
      snapshot.foregroundTurnActive = this.turns.running;
      setSnapshotBackgroundWork(snapshot, { tasks: this.background.tasks, resultPending: false });
    }
    return snapshot;
  }

  summary(): AgentSessionSummary {
    const summary: AgentSessionSummary = {
      externalSessionId: this.ref.externalSessionId,
      runtimeKind: "antigravity",
      workingDirectory: this.ref.workingDirectory,
      title: this.title,
      sessionAssociation: this.sessionScope,
      startedAt: this.startedAt,
      status: this.running ? "running" : "idle",
    };
    if (this.model.selection) summary.model = this.model.selection;
    return summary;
  }

  /** The live projection of the history, with the initial instructions first. */
  history(limit?: number): AgentSessionHistoryMessage[] {
    return withSystemPromptHistoryMessage(
      `antigravity-system-prompt:${this.ref.externalSessionId}`,
      { systemPrompt: this.systemPrompt, startedAt: this.startedAt },
      structuredClone(historyTail(this.transcript.history, limit)),
    );
  }

  /** Keeps the native model values that `session/new` or `session/load` reported. */
  open(configOptions: readonly SessionConfigOption[] | null | undefined): void {
    this.model.open(configOptions);
  }

  /** Sets the native mode that the mode setting of the session gives. */
  applyMode(configOptions: readonly SessionConfigOption[] | null | undefined): Promise<void> {
    return setAntigravitySessionMode(
      this.connection,
      this.ref.externalSessionId,
      this.approvals.nativeMode,
      configOptions,
    );
  }

  /** Ends the `session/load` replay of the transcript. */
  finishReplay(): void {
    this.transcript.finishReplay();
  }

  /**
   * Ends the setup: applies the selected model, then publishes the session with its last command
   * list. A setup with no model keeps the native model of the session.
   */
  async completeSetup(
    model: AgentModelSelection | undefined,
    options: AntigravityPublishOptions,
  ): Promise<void> {
    if (model) await this.model.select(model);
    this.loading = false;
    await this.publish([], options, true);
  }

  /** Selects a model. `null` restores the native model of the session when it opened. */
  async selectModel(model: AgentModelSelection | null): Promise<void> {
    await this.model.select(model);
    await this.publish([]);
  }

  /**
   * Applies an update of the session. A loading session keeps the replay. A live session publishes
   * what changed. Both keep the last command list for the setup publish.
   */
  applyUpdate(update: SessionUpdate): void {
    if (update.sessionUpdate === "prompt_suggestions_update") {
      // Suggestions are not history, so a replay gives none.
      if (this.loading) return;
      this.suggestion.hold(update);
      if (!this.turns.running) this.suggestion.publish(this.publisher, this.ref);
      return;
    }
    if (this.loading) {
      this.transcript.applyUpdate(update, "replay");
      this.applyState(update);
      return;
    }
    if (isAntigravityTurnContent(update)) this.turns.acceptStart();
    const slashCommandsChanged = this.applyState(update);
    const events = this.transcript.applyUpdate(update, "live");
    const backgroundEnded = this.background.apply(update);
    // The end of the last background command after its turn ends the work of the session.
    if (backgroundEnded && !this.running) events.push(this.idleEvent());
    if (
      events.length === 0 &&
      update.sessionUpdate !== "cursor_update" &&
      !slashCommandsChanged &&
      !backgroundEnded &&
      !changesAntigravitySnapshot(update)
    )
      return;
    this.publishInBackground(events, {}, slashCommandsChanged);
  }

  /** Applies the session state of an update. Returns true when the command list changed. */
  private applyState(update: SessionUpdate): boolean {
    switch (update.sessionUpdate) {
      case "usage_update":
        this.usage.apply(update, this.model.selection);
        return false;
      case "session_info_update":
        // A Workspace Session keeps the title that OpenDucktor saved.
        if (update.title && this.sessionScope.kind !== "repository") this.title = update.title;
        return false;
      case "available_commands_update":
        this.latestSlashCommands = toAntigravitySlashCommandCatalog(update);
        return true;
      default:
        return false;
    }
  }

  /** Publishes the snapshot and events of the session, with its command list when it is asked. */
  private async publish(
    events: AgentEvent[],
    options: AntigravityPublishOptions = {},
    withSlashCommands = false,
  ): Promise<void> {
    await this.transcript.forks.publish(this.publisher, this.ref, this.running, {
      snapshots: [this.snapshot()],
      removedRefs: [],
      events: toTranscriptEvents(this.ref, events),
      // A held suggestion follows the events of the turn end, in the same change.
      ...this.suggestion.take(this.ref, this.turns.running),
      ...options,
      ...(withSlashCommands &&
        this.latestSlashCommands && {
          slashCommands: { ref: this.ref, catalog: this.latestSlashCommands },
        }),
    });
  }

  /** Publishes a change without waiting. The live adapter reports a failed publish as a fault. */
  private publishInBackground(
    events: AgentEvent[],
    options?: AntigravityPublishOptions,
    withSlashCommands?: boolean,
  ): void {
    void this.publish(events, options, withSlashCommands).catch(() => undefined);
  }

  /** Answers a native permission request as `decideAntigravityPermission` decides. */
  handlePermission(
    params: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    this.turns.acceptStart();
    const decision = decideAntigravityPermission(params, {
      readOnly: this.readOnly,
      approvesRequests: this.approvals.approvesRequests,
      delegation: this.sessionScope.subagent?.binding,
    });
    if (decision.kind === "allow" && decision.routineCall)
      return requestRoutineApproval(this, this.routineApprovals, decision.routineCall, signal).then(
        (refusal) =>
          refusal === null
            ? toAntigravityPermissionResponse(params, "approve_once")
            : this.declinePermission(params, "routine", refusal),
      );
    if (decision.kind === "allow")
      return Promise.resolve(toAntigravityPermissionResponse(params, "approve_once"));
    if (decision.kind === "refuse")
      return Promise.resolve(this.declinePermission(params, decision.reason, decision.message));
    // The row of a file edit shows its change while the user decides.
    const preview = this.transcript.previewFileEdit(params.toolCall);
    if (preview.length > 0) this.publishInBackground(preview);
    return this.pending.waitForApproval(params, signal);
  }

  /** Refuses a native request and shows why in the transcript. */
  private declinePermission(params: RequestPermissionRequest, reason: string, message: string) {
    const { toolCallId } = params.toolCall;
    this.publishInBackground([
      ...this.transcript.markToolDeclined(toolCallId),
      policyNoticeEvent(this.ref, this.connection.now(), `${reason}:${toolCallId}`, message),
    ]);
    return rejectAntigravityPermission(params);
  }

  /** Shows an `elicitation/create` form as a question request, or declines a form it cannot show. */
  handleElicitation(
    params: CreateElicitationRequest,
    signal: AbortSignal,
  ): Promise<CreateElicitationResponse> {
    this.turns.acceptStart();
    const requestId = randomUUID();
    const form = toAntigravityQuestionForm(requestId, params);
    if (!form) {
      this.publishInBackground([
        policyNoticeEvent(
          this.ref,
          this.connection.now(),
          `question:${requestId}`,
          "Antigravity asked a question in a form that OpenDucktor cannot show, so OpenDucktor declined it.",
        ),
      ]);
      return Promise.resolve({ action: "decline" });
    }
    return this.pending.waitForAnswer(requestId, form, signal);
  }

  pendingApproval(requestId: string): AgentSessionLivePendingApprovalRequest {
    return this.pending.approval(requestId);
  }

  /** Replies to the exact native request of a pending approval. */
  replyApproval(requestId: string, outcome: RuntimeApprovalReplyOutcome): Promise<void> {
    const toolCallId = this.pending.replyApproval(requestId, outcome);
    return this.publish(outcome === "reject" ? this.transcript.markToolDeclined(toolCallId) : []);
  }

  /** Replies to the exact native request of a pending question. */
  replyQuestion(requestId: string, answers: string[][]): Promise<void> {
    this.pending.replyQuestion(requestId, answers);
    return this.publish([]);
  }

  /** Sends one message as a new turn or as a steer of the running turn. */
  send(input: AntigravitySendInput): Promise<AcceptedAgentUserMessage> {
    this.goalClearing = false;
    return this.turns.send(input);
  }

  /**
   * Runs a goal action as a message. `set` sends `/goal <objective>`, and a new goal replaces the
   * goal before it. Antigravity has no clear command: `clear` removes a goal that already ended, or
   * sends the stop message that its documentation names, and the goal leaves when the agent cancels
   * it. A running turn gets the message as a steer.
   */
  async controlGoal(
    command: Extract<AgentSessionGoalCommand, { kind: "set" | "clear" }>,
    options: Omit<AntigravitySendInput, "parts" | "delivery">,
  ): Promise<void> {
    const delivery = this.turns.running ? "steer" : "new_turn";
    if (command.kind === "set") {
      this.goalClearing = false;
      await this.turns.send({
        ...options,
        parts: [
          { kind: "slash_command", command: GOAL_SLASH_COMMAND },
          { kind: "text", text: command.objective },
        ],
        delivery,
      });
      return;
    }
    if (this.transcript.goals.forgetEnded()) {
      await this.publish([]);
      return;
    }
    if (!this.transcript.goals.goal) return;
    this.goalClearing = true;
    try {
      await this.turns.send({
        ...options,
        parts: [{ kind: "text", text: ANTIGRAVITY_GOAL_STOP_MESSAGE }],
        delivery,
      });
    } catch (cause) {
      this.goalClearing = false;
      this.publishInBackground([]);
      throw cause;
    }
  }

  /** Stops the running turn and waits until the runtime ends it, within the deadline. */
  async stop(deadlineMs: number): Promise<void> {
    if (this.turns.running) await this.turns.stop(deadlineMs);
    else if (this.background.active) {
      // `session/cancel` stops the background commands also when no prompt runs.
      const agent = this.connection.agent();
      await this.connection.request(() =>
        agent.notify(methods.agent.session.cancel, { sessionId: this.ref.externalSessionId }),
      );
    }
    await this.background.waitForEnd(deadlineMs);
  }

  /** Drops the running turn of a session that leaves the runtime. */
  close(reason: string): void {
    this.turns.close(reason);
    this.background.clear();
  }

  /** The terminal events of a turn or background work that the runtime stopped running. */
  settle(reason: string): AgentSessionTranscriptEvent[] {
    // The runtime process ran the tools and the background commands, so none of them runs now.
    const tools = toTranscriptEvents(this.ref, this.transcript.failRunningTools(reason));
    const waiting = this.background.active && !this.turns.running;
    this.background.clear();
    if (!waiting) return [...tools, ...this.turns.settle(reason)];
    return [...tools, ...toTranscriptEvents(this.ref, [this.idleEvent()])];
  }

  private idleEvent(): AgentEvent {
    return {
      type: "session_idle",
      externalSessionId: this.ref.externalSessionId,
      timestamp: this.connection.now(),
    };
  }
}

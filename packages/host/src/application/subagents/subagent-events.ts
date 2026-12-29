import {
  SUBAGENT_RESEND_WARNING,
  type AcceptedAgentUserMessage,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  isAcceptedUserMessage,
} from "@openducktor/contracts";
import { agentSessionRefKey, agentSessionRefsEqual } from "@openducktor/core";
import type {
  AgentSessionTurnRecord,
  TurnRelation,
} from "../../ports/agent-session-turn-store-port";
import { isReadyForTurn } from "../agent-sessions/session-foreground-readiness";
import {
  createSessionSendTracker,
  sessionSendTargetKey,
  type TrackedSend,
} from "../session-directory/session-send-tracker";
import { createEarlierReceipts } from "./subagent-earlier-receipts";
import { inlineReceipts, promptPreview, type Outcome, runKey } from "./subagent-results";
import {
  type Conversation,
  type Delegation,
  type Run,
  type SubagentRuns,
  createRun,
  latestRun,
  runForInput,
  isTerminal,
  runTarget,
} from "./subagent-runs";

export type Notice = {
  parent: Conversation;
  submissionId: string;
  results: Run[];
  messageId?: string;
  issued: boolean;
};
type TurnEnd = Extract<TrackedSend, { state: "ended" }>;
const turnOutcome = { succeeded: "completed", cancelled: "interrupted", failed: "failed" } as const;
const outcomeOf = (end: TurnEnd): Outcome => {
  const { completedAt } = end;
  if (end.outcome === "failed")
    return {
      status: "failed",
      completedAt,
      problem: {
        reason: end.error || "The runtime reported a failed turn.",
        correction:
          "Inspect the subagent transcript and send a follow-up when the problem is fixed.",
      },
    };
  if (end.outcome === "interrupted") return { status: "cancelled", completedAt };
  return { status: "succeeded", reply: end.reply, completedAt };
};

function closedSessionOutcome(
  end: TrackedSend | undefined,
  closed: "removed" | "finished",
): Outcome {
  if (end?.state === "ended") return outcomeOf(end);
  if (closed === "finished") return { status: "cancelled" };
  return {
    status: "failed",
    problem: {
      reason: "The session closed before its run ended.",
      correction: "Inspect the subagent and its pending inputs before continuing.",
    },
  };
}

export function createSubagentEvents(deps: {
  runs: SubagentRuns;
  newId: () => string;
  firstAccepted: (session: Delegation, messageId: string) => void;
  schedule: (parent: Conversation) => void;
  releaseQueue: (ref: AgentSessionLiveRef) => void;
  relate: (
    ref: AgentSessionLiveRef,
    messageId: string,
    relation: TurnRelation,
    end?: AgentSessionTurnRecord["end"],
  ) => void;
}) {
  const { runs } = deps;
  const notices = new Map<string, Notice>();
  const messages = new Map<string, Notice>();
  // Delivery serializes notice sends per parent. OpenCode can stream an entire
  // turn without a submission ID before the RPC identifies the notice.
  const sending = new Map<string, { reads: Set<string>; ended?: { run: Run; outcome: Outcome } }>();
  const reads = new WeakMap<Delegation, Set<string>>();
  const lastCompletion = new Map<string, string>();
  const parentTurns = new Map<string, string>();
  const seenRead = (session: Delegation, id: string) => {
    const entries = reads.get(session) ?? new Set<string>();
    if (entries.has(id)) return true;
    entries.add(id);
    reads.set(session, entries);
    return false;
  };
  const relate = (ref: AgentSessionLiveRef, messageId: string, results: Run[]) => {
    if (results.length)
      deps.relate(ref, messageId, { resultOf: results.map((run) => runKey(run.view)) });
  };
  const receipts = createEarlierReceipts({
    runs,
    received: (ref, messageId, run) => relate(ref, messageId, [run]),
  });
  const track = (
    run: Run,
    ref: AgentSessionLiveRef,
    event: Pick<AcceptedAgentUserMessage, "messageId" | "state">,
  ) => {
    const { runId } = run.view;
    if (!run.tracker) {
      run.tracker = createSessionSendTracker();
      run.tracker.track(runId, sessionSendTargetKey(ref), null);
    }
    run.tracker.accepted(runId, event.messageId, event.state === "read");
  };
  const accepted = (
    ref: AgentSessionLiveRef,
    event: AcceptedAgentUserMessage,
    source: "receipt" | "stream",
    submissionId = event.submissionId,
  ) => {
    const key = agentSessionRefKey(ref);
    const messageKey = JSON.stringify([key, event.messageId]);
    const pending = sending.get(key);
    if (source === "stream" && event.state === "read") pending?.reads.add(event.messageId);
    const notice =
      messages.get(messageKey) ?? (submissionId ? notices.get(submissionId) : undefined);
    if (notice && agentSessionRefsEqual(ref, notice.parent.target)) {
      notice.messageId = event.messageId;
      // The RPC can acknowledge a read before the runner journals it. Only a
      // matching transcript event proves that the turn exists.
      const observed =
        (source === "stream" && event.state === "read") || pending?.reads.has(event.messageId);
      if (!observed) messages.set(messageKey, notice);
      else {
        messages.delete(messageKey);
        notices.delete(notice.submissionId);
        relate(ref, event.messageId, notice.results);
      }
      for (const run of notice.results) {
        if (run.view.delivery === "delivered" || run.view.delivery === "suppressed") continue;
        runs.markDelivery(run, !observed && event.state === "queued" ? "inbox" : "delivered");
      }
      if (observed && source === "receipt" && pending?.ended)
        settleTurn(ref, pending.ended.run, pending.ended.outcome);
    } else if (event.state === "read") receipts.readNotice(ref, event.messageId, event.message);
    const session = runs.byRef(ref);
    if (session && !session.firstMessageId) {
      session.firstMessageId = event.messageId;
      deps.firstAccepted(session, event.messageId);
    }
    if (event.state !== "read" || source === "receipt") {
      const open = runs.open(ref);
      if (open && (open.view.status === "delivery_unknown" || open.view.status === "starting")) {
        track(open, ref, event);
        open.view = {
          ...open.view,
          status: "active",
          startedAt: event.timestamp,
          promptMessageId: event.messageId,
        };
        runs.changed(open);
      }
      return;
    }
    if (session && seenRead(session, messageKey)) return;
    if (pending) delete pending.ended;
    parentTurns.set(key, event.messageId);
    if (!session?.child || session.stopping || session.stopped) return;
    let run = latestRun(session);
    if (isTerminal(run.view) || run.historical) {
      const { title, model } = run.view;
      run = createRun(session, {
        ...runTarget(session.child, event.model ?? model),
        title,
        promptMessageId: event.messageId,
        promptPreview: promptPreview(event.message),
        runId: deps.newId(),
        startedAt: event.timestamp,
        status: "active",
      });
      runs.begin(run);
    }
    delete run.pendingOutcome;
    const startedAt = run.lastMessageId ? run.view.startedAt : event.timestamp;
    run.lastMessageId = event.messageId;
    deps.relate(ref, event.messageId, { runId: run.view.runId });
    track(run, ref, event);
    if (
      run.view.status !== "active" ||
      !run.view.promptMessageId ||
      run.view.startedAt !== startedAt
    ) {
      run.view = {
        ...run.view,
        status: "active",
        startedAt,
        promptMessageId: run.view.promptMessageId ?? event.messageId,
      };
      runs.changed(run);
    }
    deps.releaseQueue(ref);
  };
  const inboxClosed = (ref: AgentSessionLiveRef) => {
    lastCompletion.delete(agentSessionRefKey(ref));
    for (const notice of messages.values()) {
      if (!agentSessionRefsEqual(notice.parent.target, ref)) continue;
      for (const run of notice.results) {
        if (run.view.delivery !== "inbox") continue;
        runs.markDelivery(run, "unknown", {
          reason: "The parent session closed before confirming it read this result.",
          correction: SUBAGENT_RESEND_WARNING,
        });
      }
    }
  };
  const parentEnd = (ref: AgentSessionLiveRef) => {
    const key = agentSessionRefKey(ref);
    const endedTurn = parentTurns.get(key);
    parentTurns.delete(key);
    let parent: Conversation | undefined;
    for (const session of runs.childrenOf(ref)) {
      parent ??= session.parent;
      for (const child of session.runs) {
        if (child.inline !== "issued" || child.view.delivery !== "sending") continue;
        child.inline = { endedTurn };
        runs.markDelivery(child, "unknown", {
          reason: "The parent turn ended without a confirmed inline tool result.",
          correction: SUBAGENT_RESEND_WARNING,
        });
      }
    }
    if (parent) deps.schedule(parent);
  };
  const finish = (ref: AgentSessionLiveRef, run: Run, outcome: Outcome) => {
    if (run.lastMessageId) {
      // The runner's turn recorder has no start event for a prompt from before restart.
      const end: AgentSessionTurnRecord["end"] =
        run.lastMessageId === run.continuedMessageId && outcome.completedAt
          ? {
              completedAt: outcome.completedAt,
              outcome: turnOutcome[outcome.status],
              finalMessageId: outcome.status === "succeeded" ? outcome.reply?.messageId : undefined,
            }
          : undefined;
      deps.relate(ref, run.lastMessageId, { runId: run.view.runId, terminal: outcome.status }, end);
    }
    runs.finish(run, outcome);
  };
  const settleTurn = (ref: AgentSessionLiveRef, run: Run, outcome: Outcome) => {
    if (run.session.stopping || run.outcome) return;
    // A turn interruption cannot confirm that a failed stop cleared input and descendants.
    if (run.session.stopped && outcome.status === "cancelled") return;
    const outstanding = [...run.dependencies].filter(
      (item) => item.view.delivery !== "delivered" && item.view.delivery !== "suppressed",
    );
    if (outstanding.length || (outcome.status === "succeeded" && run.view.pendingInput.length)) {
      // A late inline tool receipt can settle this turn. Steered reads are
      // matched to the pending notice when its RPC identifies the message.
      if (
        outstanding.every(
          (item) =>
            item.inline && item.inline !== "issued" && item.inline.endedTurn === run.lastMessageId,
        )
      )
        run.pendingOutcome = outcome;
      else delete run.pendingOutcome;
      runs.changed(run);
      return;
    }
    finish(ref, run, outcome);
  };
  const closeTurn = (ref: AgentSessionLiveRef, run: Run, closed?: "removed" | "finished") => {
    if (run.session.stopping) return;
    const end = run.tracker?.get(run.view.runId);
    if (closed) {
      // A closed session cannot process outstanding input or child results.
      finish(ref, run, closedSessionOutcome(end, closed));
      return;
    }
    if (end?.state !== "ended") return;
    delete run.tracker;
    const outcome = outcomeOf(end);
    const pending = sending.get(agentSessionRefKey(ref));
    // A steer joins the current turn. The tracker keeps the original prompt ID.
    if (
      pending &&
      (pending.reads.has(end.messageId) ||
        (run.lastMessageId !== undefined && pending.reads.has(run.lastMessageId)))
    )
      pending.ended = { run, outcome };
    settleTurn(ref, run, outcome);
  };
  const inline = (ref: AgentSessionLiveRef, run: Run) => {
    if (
      !run.inline ||
      !agentSessionRefsEqual(run.session.parent.target, ref) ||
      (run.view.delivery !== "sending" &&
        run.view.delivery !== "unknown" &&
        run.view.delivery !== "pending")
    )
      return;
    const id =
      run.inline === "issued" ? parentTurns.get(agentSessionRefKey(ref)) : run.inline.endedTurn;
    delete run.inline;
    runs.markDelivery(run, "delivered");
    if (id) relate(ref, id, [run]);
    const parent = runs.open(ref);
    if (parent?.pendingOutcome && parent.lastMessageId === id)
      settleTurn(ref, parent, parent.pendingOutcome);
  };
  const unavailable = (ref: AgentSessionLiveRef, reason: string) => {
    const run = runs.open(ref);
    if (
      !run ||
      run.session.stopping ||
      (run.view.status !== "active" && run.view.status !== "waiting")
    )
      return;
    run.view = {
      ...run.view,
      status: "unconfirmed",
      problem: {
        reason,
        correction: "Open the subagent and check its runtime connection. Do not repeat the prompt.",
      },
    };
    runs.changed(run);
    runs.interruptWait(run);
  };
  const updateLiveRun = (session: AgentSessionLiveSnapshot) => {
    const run = runForInput(runs.byRef(session.ref));
    if (!run) return;
    if (run.view.status === "unconfirmed" && !run.historical) {
      run.view = { ...run.view, status: "active" };
      runs.changed(run);
      deps.schedule(run.session.parent);
    }
    runs.updateInputs(run, session);
    if (
      run.pendingOutcome &&
      !run.view.pendingInput.length &&
      !run.view.waitingFor.includes("result_delivery") &&
      isReadyForTurn(session)
    )
      settleTurn(session.ref, run, run.pendingOutcome);
  };
  const observe = (changes: readonly AgentSessionLiveEnvelope[]) => {
    for (const change of changes) {
      if (change.type === "fault" && change.statusUnavailable && change.ref) {
        unavailable(change.ref, change.message);
        continue;
      }
      if (change.type === "session_upsert") {
        if (change.provenance === "baseline") continue;
        const { session } = change;
        if (session.statusUnavailableReason) {
          unavailable(session.ref, session.statusUnavailableReason);
          continue;
        }
        updateLiveRun(session);
        runs.scheduleParent(session.ref);
        continue;
      }
      if (change.type === "session_removed") {
        inboxClosed(change.ref);
        const run = runs.unfinished(change.ref);
        run?.tracker?.observe(change);
        if (run) closeTurn(change.ref, run, "removed");
        parentEnd(change.ref);
        continue;
      }
      if (change.type !== "transcript_event" || change.provenance === "baseline") continue;
      const { event } = change;
      const ref = event.sessionRef;
      if (event.type === "user_message" && isAcceptedUserMessage(event)) {
        accepted(ref, event, "stream");
        continue;
      }
      const run = runs.unfinished(ref);
      if (
        run?.tracker &&
        (event.type === "assistant_message" || event.type === "assistant_part") &&
        event.reportedModelId &&
        event.reportedModelId !== run.view.executedModel
      ) {
        run.view = { ...run.view, executedModel: event.reportedModelId };
        runs.changed(run);
      }
      if (event.type === "assistant_part") {
        const { part } = event;
        if (part.kind !== "tool") continue;
        for (const child of inlineReceipts(ref.runtimeKind, part, runs.lookup)) {
          inline(ref, child);
          receipts.readResult(ref, parentTurns.get(agentSessionRefKey(ref)), child);
        }
        continue;
      }
      if (event.type === "session_turn_finished") {
        const key = agentSessionRefKey(ref);
        const current = parentTurns.get(key) ?? run?.lastMessageId;
        if (
          lastCompletion.get(key) === event.completionId ||
          (current && event.messageIds.length && !event.messageIds.includes(current))
        )
          continue;
        lastCompletion.set(key, event.completionId);
      }
      if (event.type === "session_finished") inboxClosed(ref);
      run?.tracker?.observe(change);
      if (
        event.type === "session_turn_finished" ||
        event.type === "session_finished" ||
        (event.type === "session_idle" && event.turnOutcome !== undefined)
      ) {
        parentEnd(ref);
        if (run) closeTurn(ref, run, event.type === "session_finished" ? "finished" : undefined);
      }
    }
  };
  /** Follows the turn of a saved run again. It can finish without another user message. */
  const follow = (ref: AgentSessionLiveRef, run: Run) => {
    delete run.historical;
    if (!run.lastMessageId) return;
    const { problem: _, ...view } = run.view;
    run.view = { ...view, status: "active" };
    track(run, ref, { messageId: run.lastMessageId, state: "read" });
  };
  return {
    observe,
    follow,
    readParent: receipts.readParent,
    continued: (ref: AgentSessionLiveRef) => {
      const run = runForInput(runs.byRef(ref));
      if (!run?.historical || !run.lastMessageId) return;
      run.continuedMessageId = run.lastMessageId;
      follow(ref, run);
      runs.changed(run);
    },
    receipt: (ref: AgentSessionLiveRef, event: AcceptedAgentUserMessage) =>
      accepted(ref, event, "receipt"),
    forget: (keys: ReadonlySet<string>) => {
      for (const key of keys) {
        parentTurns.delete(key);
        sending.delete(key);
        lastCompletion.delete(key);
      }
      for (const notice of notices.values()) {
        const key = agentSessionRefKey(notice.parent.target);
        if (!keys.has(key)) continue;
        notices.delete(notice.submissionId);
        if (notice.messageId) messages.delete(JSON.stringify([key, notice.messageId]));
      }
    },
    sending: (notice: Notice) => {
      notices.set(notice.submissionId, notice);
      sending.set(agentSessionRefKey(notice.parent.target), { reads: new Set() });
    },
    sent: (notice: Notice, receipt: AcceptedAgentUserMessage | undefined) => {
      const { target } = notice.parent;
      if (receipt) accepted(target, receipt, "receipt", notice.submissionId);
      sending.delete(agentSessionRefKey(target));
      return !!notice.messageId;
    },
    refused: (notice: Notice) => notices.delete(notice.submissionId),
    ownsNotice: (target: AgentSessionLiveRef, submissionId: string) => {
      const notice = notices.get(submissionId);
      return !!notice && agentSessionRefsEqual(notice.parent.target, target);
    },
  };
}
export type SubagentEvents = ReturnType<typeof createSubagentEvents>;

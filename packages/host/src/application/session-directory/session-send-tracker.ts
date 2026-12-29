import { parentCanAnswer } from "../subagents/subagent-input";
import type {
  AgentQueuedMessageState,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentTurnOutcome,
} from "@openducktor/contracts";

/**
 * What the host knows about one agent send. No other source keeps the run that handled a steered
 * or earlier message, so the tracker follows the live stream.
 */
export type TrackedSend =
  | {
      readonly state: "pending";
      readonly target: string;
      /** The last state of the send in the message queue, or null before the queue held it. */
      queueState: AgentQueuedMessageState | null;
      /** The command that starts the message, which the runtime runs with no user message. */
      readonly command: SendCommand | null;
    }
  /** The runtime holds the message in its inbox. */
  | { readonly state: "inbox"; readonly target: string; readonly messageId: string }
  /** The message joined a run that still works. */
  | { readonly state: "accepted"; readonly target: string; readonly messageId: string }
  | { readonly state: "removed"; readonly target: string }
  | {
      readonly state: "ended";
      readonly target: string;
      readonly messageId: string;
      readonly outcome: AgentTurnOutcome;
      readonly completedAt?: string;
      readonly reply: { readonly messageId: string; readonly text: string } | null;
      /** The error of a session that failed, such as a runtime stream failure. */
      readonly error: string | null;
    };

type LastReply = { messageId: string; text: string; at: number };

/** A command that starts a turn, or a goal action that starts no work, such as `/goal pause`. */
export type SendCommand = "turn" | "no_turn";

export type SessionSendTracker = {
  /** Starts to follow a send before its submit, so no live event of the send can come first. */
  readonly track: (sendId: string, target: string, command: SendCommand | null) => void;
  readonly forget: (sendId: string) => void;
  /** Records the message that the submit result names. `read`: the runtime works on it. */
  readonly accepted: (sendId: string, messageId: string, read: boolean) => void;
  /** Records that the runtime took the command of a send, which makes no user message. */
  readonly commandAccepted: (sendId: string) => void;
  readonly get: (sendId: string) => TrackedSend | undefined;
  /** True while a send to the target has no end. */
  readonly awaits: (target: string) => boolean;
  readonly observe: (envelope: AgentSessionLiveEnvelope) => void;
  /** Forgets the sends to the sessions of removed runners. */
  readonly retainRunners: (runnerIds: ReadonlySet<string>) => void;
  /** Calls `listener` once, at the next live change of the target. Returns a cancel function. */
  readonly onNextChange: (target: string, listener: () => void) => () => void;
};

/** The key of a runtime session: its runner, its runtime, and its native ID. */
export const sessionSendTargetKey = (
  ref: Pick<AgentSessionLiveRef, "runnerId" | "runtimeKind" | "externalSessionId">,
): string => `${ref.runnerId}:${ref.runtimeKind}:${ref.externalSessionId}`;

const SESSION_SEND_TRACKER_LIMIT = 500;
const ACCEPTED: ReadonlySet<TrackedSend["state"]> = new Set(["accepted"]);
const RUNNING: ReadonlySet<TrackedSend["state"]> = new Set(["accepted", "inbox"]);
const OPEN: ReadonlySet<TrackedSend["state"]> = new Set(["pending", "accepted", "inbox"]);
const DELIVERING: ReadonlySet<AgentQueuedMessageState> = new Set([
  "sending",
  "steering",
  "acceptance_unknown",
]);

export const createSessionSendTracker = (
  limit: number = SESSION_SEND_TRACKER_LIMIT,
): SessionSendTracker => {
  // Map order is insertion order, so the first key is the oldest send.
  const sends = new Map<string, TrackedSend>();
  const sendIdsByTarget = new Map<string, Set<string>>();
  // The sends that ended or left the queue, oldest first. Eviction drops them first.
  const finished = new Set<string>();
  const lastReplies = new Map<string, LastReply>();
  const lastErrors = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  // The targets whose sends changed during the current observation. Waiters wake only for them.
  const changedTargets = new Set<string>();

  const notify = (target: string) => {
    const waiting = listeners.get(target);
    if (!waiting) return;
    listeners.delete(target);
    for (const listener of waiting) listener();
  };
  /** Wakes the waiters of each target whose sends changed. */
  const notifyChanged = () => {
    const targets = [...changedTargets];
    changedTargets.clear();
    for (const target of targets) notify(target);
  };
  const setSend = (sendId: string, send: TrackedSend) => {
    sends.set(sendId, send);
    if (send.state === "ended" || send.state === "removed") finished.add(sendId);
    changedTargets.add(send.target);
  };
  const removeSend = (sendId: string) => {
    const send = sends.get(sendId);
    if (!send) return;
    sends.delete(sendId);
    finished.delete(sendId);
    const ids = sendIdsByTarget.get(send.target);
    ids?.delete(sendId);
    if (ids?.size === 0) sendIdsByTarget.delete(send.target);
  };
  const sendsOf = function* (target: string): Generator<[string, TrackedSend]> {
    for (const sendId of sendIdsByTarget.get(target) ?? []) {
      const send = sends.get(sendId);
      if (send) yield [sendId, send];
    }
  };
  const hasOpenSend = (target: string, states: ReadonlySet<TrackedSend["state"]>) => {
    for (const [, send] of sendsOf(target)) if (states.has(send.state)) return true;
    return false;
  };
  const evict = () => {
    while (sends.size > limit) {
      const oldest = finished.values().next().value ?? sends.keys().next().value;
      if (oldest === undefined) return;
      removeSend(oldest);
    }
  };
  /** Ends the sends of the target in one of `states` with the end of their turn. */
  const endSends = (
    target: string,
    states: ReadonlySet<TrackedSend["state"]>,
    end: Pick<
      Extract<TrackedSend, { state: "ended" }>,
      "outcome" | "reply" | "error" | "completedAt"
    >,
  ) => {
    lastReplies.delete(target);
    lastErrors.delete(target);
    for (const [sendId, send] of sendsOf(target)) {
      if (!states.has(send.state)) continue;
      if (send.state !== "accepted" && send.state !== "inbox") continue;
      setSend(sendId, { state: "ended", target, messageId: send.messageId, ...end });
    }
  };
  /** Ends the sends whose turn still runs. An error makes the outcome a failure. */
  const endOpenSends = (target: string, error: string | null, outcome: AgentTurnOutcome) =>
    endSends(target, RUNNING, { outcome: error === null ? outcome : "failed", reply: null, error });
  const accept = (sendId: string, send: TrackedSend, messageId: string, read: boolean) => {
    if (send.state !== "pending" && send.state !== "inbox") return;
    setSend(sendId, {
      state: read ? "accepted" : "inbox",
      target: send.target,
      messageId,
    });
  };

  // A command runs with no user message, so the send ID names its turn. A goal action that starts
  // no work ends at once.
  const acceptCommand = (sendId: string, send: TrackedSend) => {
    if (send.state !== "pending" || send.command === null) return;
    if (send.command === "no_turn")
      setSend(sendId, {
        state: "ended",
        target: send.target,
        messageId: sendId,
        outcome: "completed",
        reply: null,
        error: null,
      });
    else setSend(sendId, { state: "accepted", target: send.target, messageId: sendId });
  };

  const observeTranscript = (
    event: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>["event"],
  ) => {
    const target = sessionSendTargetKey(event.sessionRef);
    switch (event.type) {
      case "user_message": {
        for (const [sendId, send] of sendsOf(target)) {
          const matches =
            (send.state === "pending" && event.submissionId === sendId) ||
            (send.state === "inbox" && send.messageId === event.messageId);
          if (matches && event.state !== "pending")
            accept(sendId, send, event.messageId, event.state === "read");
        }
        return;
      }
      case "assistant_message": {
        if (!hasOpenSend(target, ACCEPTED)) return;
        if (event.questionRequest && !parentCanAnswer(event.questionRequest)) return;
        const at = Date.parse(event.timestamp);
        const current = lastReplies.get(target);
        if (!current || at >= current.at)
          lastReplies.set(target, { messageId: event.messageId, text: event.message, at });
        return;
      }
      case "transcript_retracted": {
        const current = lastReplies.get(target);
        if (current && event.messageIds.includes(current.messageId)) lastReplies.delete(target);
        return;
      }
      case "session_turn_finished":
      case "session_idle": {
        if (event.turnOutcome === undefined) return;
        const reply = lastReplies.get(target);
        const { turnOutcome } = event;
        endSends(target, ACCEPTED, {
          outcome: turnOutcome,
          completedAt: reply ? new Date(reply.at).toISOString() : event.timestamp,
          reply:
            turnOutcome === "completed" && reply
              ? { messageId: reply.messageId, text: reply.text }
              : null,
          error: turnOutcome === "failed" ? (lastErrors.get(target) ?? null) : null,
        });
        return;
      }
      // A session that finishes ends the turns of its sends: a stop without an error, else a failure.
      case "session_finished": {
        endOpenSends(target, lastErrors.get(target) ?? null, "interrupted");
        return;
      }
      // An error alone does not end a turn: Codex reports request errors and goes on. The error
      // names why a send failed when its turn fails or its session closes.
      case "turn_error":
      case "session_error": {
        if (hasOpenSend(target, RUNNING)) lastErrors.set(target, event.message);
        return;
      }
      default:
        return;
    }
  };

  /** Text deltas change no send, so they wake no waiter. */
  const observeEnvelope = (envelope: AgentSessionLiveEnvelope) => {
    if (envelope.type === "transcript_event") {
      observeTranscript(envelope.event);
      return;
    }

    if (envelope.type === "message_queue_updated") {
      const { queue } = envelope;
      const target = sessionSendTargetKey(queue.target);
      const queueStates = new Map(
        queue.entries.map(({ submissionId, state }) => [submissionId, state]),
      );
      for (const [sendId, send] of sendsOf(target)) {
        if (send.state !== "pending") continue;
        const queueState = queueStates.get(sendId);
        if (queueState !== undefined) send.queueState = queueState;
        // A send that leaves the queue while it waits was removed, also from a paused queue, which
        // delivers nothing. One that leaves while the queue delivers it reached the runtime, and
        // its live user message follows, except for a command.
        else if (send.queueState === "queued" || send.queueState === "editing")
          setSend(sendId, { state: "removed", target });
        else if (send.queueState !== null && DELIVERING.has(send.queueState))
          acceptCommand(sendId, send);
      }
      notify(target);
      return;
    }
    if (envelope.type === "session_removed") {
      // A session that closes ends the turns of its sends, such as after a Claude stream failure.
      const target = sessionSendTargetKey(envelope.ref);
      endOpenSends(
        target,
        lastErrors.get(target) ?? "The session closed before its turn ended.",
        "failed",
      );
      notify(target);
      return;
    }
    if (envelope.type === "session_upsert") {
      const { ref } = envelope.session;
      notify(sessionSendTargetKey(ref));
    }
  };

  return {
    track: (sendId, target, command) => {
      sends.set(sendId, { state: "pending", target, queueState: null, command });
      const ids = sendIdsByTarget.get(target) ?? new Set();
      ids.add(sendId);
      sendIdsByTarget.set(target, ids);
      evict();
    },
    forget: removeSend,
    accepted: (sendId, messageId, read) => {
      const send = sends.get(sendId);
      if (send) accept(sendId, send, messageId, read);
      notifyChanged();
    },
    commandAccepted: (sendId) => {
      const send = sends.get(sendId);
      if (send) acceptCommand(sendId, send);
      notifyChanged();
    },
    get: (sendId) => sends.get(sendId),
    awaits: (target) => hasOpenSend(target, OPEN),
    observe: (envelope) => {
      observeEnvelope(envelope);
      notifyChanged();
    },
    retainRunners: (runnerIds) => {
      for (const [target, ids] of sendIdsByTarget) {
        if (runnerIds.has(target.slice(0, target.indexOf(":")))) continue;
        for (const sendId of ids) removeSend(sendId);
        lastReplies.delete(target);
        lastErrors.delete(target);
        notify(target);
      }
    },
    onNextChange: (target, listener) => {
      const waiting = listeners.get(target) ?? new Set();
      waiting.add(listener);
      listeners.set(target, waiting);
      return () => {
        waiting.delete(listener);
        if (waiting.size === 0 && listeners.get(target) === waiting) listeners.delete(target);
      };
    },
  };
};

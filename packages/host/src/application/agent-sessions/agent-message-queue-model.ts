import {
  ACCEPTANCE_UNKNOWN_ERROR,
  type QueuePause,
} from "../../ports/session-message-queue-store-port";
export type { QueuePause } from "../../ports/session-message-queue-store-port";
import type {
  AcceptedAgentUserMessage,
  AgentMessageQueueAction,
  AgentMessageQueueSnapshot,
  AgentMessageSubmitInput,
  AgentMessageTarget,
  AgentQueuedMessage,
  AgentQueuedMessageState,
} from "@openducktor/contracts";
import { isQueuedDeliveryStarted } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentSessionSendContent } from "./agent-session-operation-policy";

/** A message with the submission ID that names it in the queue and in its accepted form. */
export type SubmittedContent = AgentSessionSendContent & { readonly submissionId: string };

export type QueueEntry = {
  readonly submissionId: string;
  readonly queuedAt: string;
  content: SubmittedContent;
  error?: string;
  unavailableAttachmentIds?: string[];
  /** The native message ID of a delivery that has no conclusive result. */
  unknownMessageId?: string;
} & (
  | {
      state: "editing";
      /** Identifies the current edit, so a Save or Cancel from an older edit cannot end it. */
      editId: string;
    }
  | { state: Exclude<AgentQueuedMessageState, "editing">; editId?: undefined }
);

export type MessageQueue = {
  readonly key: string;
  target: AgentMessageTarget;
  revision: number;
  durable?: boolean;
  entries: QueueEntry[];
  pause: QueuePause | null;
  pauseHold?: { blocksDelivery: boolean; writeFailed: boolean };
  /**
   * True while a new turn is in flight: a send of the composer, or the delivery of the first
   * entry. It keeps the queue, because the result of the send can still change it.
   */
  sendingNewTurn: boolean;
  /** A send prepared on a lost link stays obsolete even after a quick reattachment. */
  runnerGeneration: number;
  queuedSteerInFlight: boolean;
  /** A batch can end while the send that started the turn still awaits its receipt. */
  checkAfterSend?: boolean;
};

/** No message can reach a session that left its runtime until the user reopens it. */
export const SESSION_LEFT_RUNTIME_REASON =
  "The session is not running. Reopen it, then resume the queue.";
export const ACCEPTANCE_UNKNOWN_REASON =
  "OpenDucktor cannot tell if the agent received a message. Check the conversation, then dismiss the message marked “Delivery unknown”.";
export const QUEUE_SETTLEMENT_WRITE_FAILED_REASON =
  "OpenDucktor could not save the queue after delivery started. Restart the host, then check the conversation and review the queue before resuming.";

/**
 * Why the queue waits, in words the user knows. The Resume queue button is the action, so the
 * text names an action only when Resume cannot work.
 */
const pauseMessage = (pause: QueuePause): string => {
  switch (pause.cause) {
    case "stopped":
      return "You stopped the agent.";
    case "turn_interrupted":
      return "The last turn stopped before it finished.";
    case "turn_failed":
      return "The last turn failed.";
    case "left_runtime":
      return SESSION_LEFT_RUNTIME_REASON;
    case "acceptance_unknown":
      return ACCEPTANCE_UNKNOWN_REASON;
    case "acceptance_confirmed":
      return "The agent received the message whose delivery was unknown.";
    case "acceptance_dismissed":
      return "You dismissed a message that the agent may have received. Check the conversation before you send the next one.";
    case "agent_error":
      return `The agent stopped with an error: ${pause.detail}`;
    case "usage_limit":
      return `The agent reached a usage limit: ${pause.detail} The next message waits until the session resumes.`;
    case "delivery_failed":
      return pause.detail;
    case "steer_failed":
      return `Steering failed: ${pause.detail}`;
    case "accepted_then_failed":
      return `The agent received the message, but a later update failed: ${pause.detail}`;
  }
};

const visiblePause = (queue: MessageQueue): AgentMessageQueueSnapshot["pause"] => {
  if (queue.pauseHold?.writeFailed && queue.entries.length > 0) {
    if (queue.entries.some(isQueuedDeliveryStarted))
      return { message: QUEUE_SETTLEMENT_WRITE_FAILED_REASON };
    if (queue.pause?.cause !== "acceptance_unknown") {
      return {
        message:
          "OpenDucktor could not save the queue. Check available disk space and database permissions, then resume the queue.",
      };
    }
  }
  return queue.pause === null ? null : { message: pauseMessage(queue.pause) };
};

/** The submission ID stays with the content, so the accepted message can name it. */
export const contentOf = ({
  mode: _mode,
  ...content
}: AgentMessageSubmitInput): AgentSessionSendContent => content;

export const actionError = (message: string) =>
  new HostValidationError({ field: "action", message });

export const snapshotOf = (queue: MessageQueue): AgentMessageQueueSnapshot => ({
  target: queue.target,
  revision: queue.revision,
  entries: queue.entries.map((entry): AgentQueuedMessage => {
    const fields = {
      submissionId: entry.submissionId,
      parts: entry.content.parts,
      queuedAt: entry.queuedAt,
    };
    const message: AgentQueuedMessage =
      entry.state === "editing"
        ? { ...fields, state: entry.state, editId: entry.editId }
        : { ...fields, state: entry.state };
    if (entry.unavailableAttachmentIds?.length)
      message.unavailableAttachmentIds = entry.unavailableAttachmentIds;
    if (entry.error !== undefined) message.error = entry.error;
    return message;
  }),
  pause: visiblePause(queue),
});

/** The runtime gave no conclusive answer, so the entry must not be sent again. */
export const markAcceptanceUnknown = (entry: QueueEntry, messageId?: string): void => {
  entry.state = "acceptance_unknown";
  if (messageId) entry.unknownMessageId = messageId;
  entry.error = ACCEPTANCE_UNKNOWN_ERROR;
};

/** Finds the pending entry of an accepted message by its submission or unknown native ID. */
export const findAcceptedEntry = (
  queue: MessageQueue,
  message: Pick<AcceptedAgentUserMessage, "messageId" | "submissionId">,
): QueueEntry | undefined =>
  queue.entries.find((candidate) =>
    candidate.state === "acceptance_unknown"
      ? candidate.unknownMessageId === message.messageId ||
        candidate.submissionId === message.submissionId
      : isQueuedDeliveryStarted(candidate) && candidate.submissionId === message.submissionId,
  );

/** A pause ends with the last entry, because nothing waits. Returns true when it ended one. */
export const endPauseIfEmpty = (queue: MessageQueue, clearAcceptedFailure = false): boolean => {
  if (
    queue.entries.length > 0 ||
    queue.pause === null ||
    (!clearAcceptedFailure && queue.pause.cause === "accepted_then_failed")
  )
    return false;
  queue.pause = null;
  return true;
};

export const removeEntry = (queue: MessageQueue, entry: QueueEntry): void => {
  queue.entries = queue.entries.filter((candidate) => candidate !== entry);
  endPauseIfEmpty(queue);
};

export const removeAcceptedEntry = (
  draft: MessageQueue,
  acceptedMessage: Pick<AcceptedAgentUserMessage, "messageId" | "submissionId">,
) => {
  const entry = findAcceptedEntry(draft, acceptedMessage);
  if (!entry) return undefined;
  removeEntry(draft, entry);
  if (
    draft.pause?.cause === "acceptance_unknown" &&
    !draft.entries.some((candidate) => candidate.state === "acceptance_unknown")
  )
    draft.pause = { cause: "acceptance_confirmed" };
  return entry;
};

const blockedActionMessage = (state: QueueEntry["state"]): string => {
  switch (state) {
    case "sending":
    case "steering":
      return "Delivery of this message already started.";
    case "acceptance_unknown":
      return ACCEPTANCE_UNKNOWN_ERROR;
    case "editing":
    case "queued":
      return "Save or cancel the edit of this message first.";
  }
};

export const findEntry = (queue: MessageQueue | undefined, submissionId: string) => {
  const entry = queue?.entries.find((candidate) => candidate.submissionId === submissionId);
  if (!queue || !entry) {
    return Effect.fail(actionError("This message is no longer in the queue."));
  }
  return Effect.succeed({ queue, entry });
};

/**
 * Checks the state of an entry and changes it in one step, so automatic delivery cannot start
 * the same entry between the check and the change.
 */
export const transitionEntry = (
  entry: QueueEntry,
  allowed: AgentQueuedMessageState[],
  apply: () => void,
): Effect.Effect<void, HostValidationError> =>
  Effect.suspend(() => {
    if (!allowed.includes(entry.state)) {
      return Effect.fail(actionError(blockedActionMessage(entry.state)));
    }
    apply();
    return Effect.void;
  });

/** Checks that a Save or Cancel belongs to the current edit of the entry. */
const requireCurrentEdit = (entry: QueueEntry, editId: string) =>
  entry.editId === editId
    ? Effect.void
    : Effect.fail(
        actionError("This edit ended or changed elsewhere. Open the message again to edit it."),
      );

/**
 * Applies an edit or a removal. It returns true when the change can release the queue.
 * `nextEditId` names the edit that `begin_edit` starts.
 */
export const changeEntry = (
  queue: MessageQueue,
  entry: QueueEntry,
  action: Exclude<AgentMessageQueueAction, { kind: "resume" | "steer" }>,
  nextEditId: () => string,
): Effect.Effect<boolean, HostValidationError> => {
  switch (action.kind) {
    case "begin_edit":
      return transitionEntry(entry, ["queued"], () => {
        entry.state = "editing";
        entry.editId = nextEditId();
      }).pipe(Effect.as(false));
    case "save_edit":
      return requireCurrentEdit(entry, action.editId).pipe(
        Effect.andThen(
          transitionEntry(entry, ["editing"], () => {
            entry.content = { ...entry.content, parts: action.parts };
            entry.state = "queued";
            delete entry.editId;
            delete entry.error;
            delete entry.unavailableAttachmentIds;
          }),
        ),
        Effect.as(true),
      );
    case "cancel_edit":
      return requireCurrentEdit(entry, action.editId).pipe(
        Effect.andThen(
          transitionEntry(entry, ["editing"], () => {
            entry.state = "queued";
            delete entry.editId;
          }),
        ),
        Effect.as(true),
      );
    case "dismiss":
      return transitionEntry(entry, ["acceptance_unknown"], () => {
        removeEntry(queue, entry);
        if (queue.pause && queue.pause.cause !== "acceptance_unknown") return;
        queue.pause =
          queue.entries.length === 0
            ? null
            : queue.entries.some((candidate) => candidate.state === "acceptance_unknown")
              ? { cause: "acceptance_unknown" }
              : { cause: "acceptance_dismissed" };
      }).pipe(Effect.as(false));
    case "remove":
      return (
        entry.state === "editing"
          ? requireCurrentEdit(entry, action.editId ?? "")
          : action.editId === undefined
            ? Effect.void
            : Effect.fail(
                actionError(
                  "This edit ended or changed elsewhere. Open the message again to edit it.",
                ),
              )
      ).pipe(
        Effect.andThen(
          transitionEntry(entry, ["queued", "editing"], () => removeEntry(queue, entry)),
        ),
        Effect.as(true),
      );
  }
};

/** These edits manage saved entries without sending a message to the runtime. */
export const isQueueMaintenance = (
  action: AgentMessageQueueAction,
  queue: MessageQueue | undefined,
): boolean =>
  action.kind === "dismiss" ||
  action.kind === "remove" ||
  action.kind === "begin_edit" ||
  action.kind === "cancel_edit" ||
  (action.kind === "resume" &&
    queue !== undefined &&
    (queue.entries.length === 0 ||
      queue.entries.some((entry) => entry.state === "acceptance_unknown")));

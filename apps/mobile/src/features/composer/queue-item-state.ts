import {
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  type AgentQueuedMessage,
  type AgentSessionUserMessagePart,
} from "@openducktor/contracts";
import type { AgentModelAttachmentSupport } from "@openducktor/core";
import { validateComposerAttachments } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  type QueuedMessageSteerContext,
  queuedMessageSteerBlockedReason,
} from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import { readQueuedMessage } from "@openducktor/frontend-core/citations/queued-message-citations";
import {
  buildQueuedMessageContent,
  type QueuedMessageContent,
  queuedMessagePreview,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";

/** What one Message Queue card shows and which actions it offers. */
export type QueueItemView = {
  submissionId: string;
  state: AgentQueuedMessage["state"];
  /** The parts of the message without its citations block, which the card shows as text and chips. */
  parts: readonly AgentSessionUserMessagePart[];
  /** The cited passages that the message carries. */
  citations: readonly SentChatCitation[];
  /** The text, chips, attached contexts, and sender of the message, as the transcript reads it. */
  content: QueuedMessageContent;
  /** The text of the message without its citations block, with chips as their labels. */
  preview: string;
  attachmentNames: string[];
  /** The delivery label, such as "Queued" or "Delivery unknown". */
  statusLabel: string;
  /** Why this card offers no action now, or null when it offers them. */
  note: string | null;
  isEditing: boolean;
  canSteer: boolean;
  /** Why Steer now is closed, or null when it is open. */
  steerBlockedReason: string | null;
  canEdit: boolean;
  canRemove: boolean;
  canDismiss: boolean;
  unavailableAttachmentIds: readonly string[];
  /** The last delivery failure of the message. */
  error: string | null;
};

const STATUS_LABELS = {
  queued: "Queued",
  editing: "Editing",
  sending: "Sending…",
  steering: "Steering…",
  acceptance_unknown: "Delivery unknown",
} satisfies Record<AgentQueuedMessage["state"], string>;

export const DELIVERY_UNKNOWN_NOTE =
  "OpenDucktor cannot tell if the agent received this message. Check the conversation, then dismiss it.";

export const resolveQueuedMessageEditState = (
  draft: AgentChatComposerDraft,
  {
    attachmentSupport,
    attachmentUnavailableReason,
    unavailableAttachmentIds,
    commandsOpen,
    isPending,
    hasCitations,
  }: {
    attachmentSupport: AgentModelAttachmentSupport | undefined;
    attachmentUnavailableReason: string | null;
    unavailableAttachmentIds?: readonly string[] | undefined;
    commandsOpen: boolean;
    isPending: boolean;
    /** The message keeps cited passages, so it can be saved without text. */
    hasCitations: boolean;
  },
) => {
  const attachments = draft.attachments ?? [];
  const attachmentErrors = attachmentUnavailableReason
    ? Object.fromEntries(attachments.map(({ id }) => [id, attachmentUnavailableReason] as const))
    : validateComposerAttachments(attachments, attachmentSupport);
  const unavailable = new Set(unavailableAttachmentIds);
  for (const { id } of attachments) {
    if (unavailable.has(id)) attachmentErrors[id] = LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE;
  }
  return {
    attachmentErrors,
    canSave:
      commandsOpen &&
      !isPending &&
      (draftHasMeaningfulContent(draft) || hasCitations) &&
      Object.keys(attachmentErrors).length === 0,
  };
};

/**
 * Builds a queue card. Only a queued message takes Steer now, Edit, and Remove. A message on its
 * way shows its state, and a message with an unknown delivery waits for the runtime to show it.
 */
export const buildQueueItemView = (
  entry: AgentQueuedMessage,
  {
    steerContext,
    actionRuns,
    commandsOpen,
    maintenanceOpen = commandsOpen,
    dismissAvailable = true,
  }: {
    steerContext: QueuedMessageSteerContext;
    /** True while a queue action of this message runs. */
    actionRuns: boolean;
    /** False while the host connection cannot take commands. */
    commandsOpen: boolean;
    maintenanceOpen?: boolean;
    dismissAvailable?: boolean;
  },
): QueueItemView => {
  const { parts, citations } = readQueuedMessage(entry.parts);
  const content = buildQueuedMessageContent(parts);
  const isQueued = entry.state === "queued";
  const idle = isQueued && commandsOpen && !actionRuns;
  const steerBlockedReason = isQueued ? queuedMessageSteerBlockedReason(entry, steerContext) : null;
  return {
    submissionId: entry.submissionId,
    state: entry.state,
    parts,
    citations,
    content,
    preview: queuedMessagePreview(content),
    attachmentNames: parts.flatMap((part) =>
      part.kind === "attachment" ? [part.attachment.name] : [],
    ),
    statusLabel: STATUS_LABELS[entry.state],
    note: entry.state === "acceptance_unknown" ? DELIVERY_UNKNOWN_NOTE : null,
    isEditing: entry.state === "editing",
    canSteer: idle && steerBlockedReason === null,
    steerBlockedReason,
    canEdit: idle,
    canRemove: isQueued && maintenanceOpen && !actionRuns,
    canDismiss:
      entry.state === "acceptance_unknown" && dismissAvailable && maintenanceOpen && !actionRuns,
    unavailableAttachmentIds: entry.unavailableAttachmentIds ?? [],
    error: entry.error ?? null,
  };
};

/**
 * What a screen reader reads for a queue card, which is one element: the state and the text of
 * the message, its last delivery failure, and, on an open stack, why it offers no action. A
 * closed stack names the count of queued messages and reads the front card.
 */
export const queueCardLabel = (
  view: QueueItemView,
  { spread, count }: { spread: boolean; count: number },
): string => {
  const citationCount = view.citations.length;
  const citations = citationCount === 1 ? "1 cited passage" : `${citationCount} cited passages`;
  const summary = [view.preview, citationCount > 0 ? citations : null, ...view.attachmentNames]
    .filter(Boolean)
    .join(", ");
  const base = spread
    ? `${view.statusLabel}: ${summary}`
    : `${count} queued ${count === 1 ? "message" : "messages"}. ${summary}`;
  return [base, view.error ? `Failed: ${view.error}` : null, spread ? view.note : null]
    .filter(Boolean)
    .join(". ");
};

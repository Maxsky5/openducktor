import { findCatalogModel, type AgentModelSelection } from "@openducktor/core";
import { runtimeCatalogQueryKeys, type CachedRuntimeCatalog } from "../queries/runtime-catalog";
import {
  formatSessionId,
  isAcceptedUserMessage,
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type HandoffNativeSession,
  type SideChat,
  type SideChatStart,
  type RunnerId,
} from "@openducktor/contracts";
import { matchQuery } from "@tanstack/react-query";
import { createStore } from "zustand/vanilla";
import type { ClientConnection } from "../connection/client-connection";
import { perConnection } from "../lib/per-connection";
import {
  type AgentSessionIdentityLike,
  handoffNativeSessionOf,
  matchesAgentSessionIdentity,
} from "../lib/agent-session-identity";
import { isOutcomeUnknown } from "../lib/command-outcome";
import { admitSideChat, cachedSideChats, sideChatInventoryOptions } from "../queries/side-chats";
import { type AgentChatComposerDraft } from "../drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "../drafts/agent-chat-composer-message-parts";
import { resolveDraftSessionReferences } from "../drafts/session-link-paste";
import {
  createAgentChatSendAttachmentStager,
  prepareSubmissionDraft,
  resolveAgentChatSendDraftParts,
} from "./send/agent-chat-send-draft";
import type { AgentMessageQueuesStore } from "./agent-message-queues-store";
import { sideChatIdentity } from "./side-chat-model";
import { agentChatKey } from "../lib/agent-session-identity";

type Delivery =
  | { kind: "pending" }
  | { kind: "removed" }
  | { kind: "queued" | "accepted"; recipient: AgentSessionIdentityLike };

type Start = {
  runnerId: RunnerId;
  childId: string;
  hasQuestion: boolean;
  parent: AgentChatRef;
  submissionId: string;
  // The live stream can settle delivery before the start command returns.
  phase: "requesting" | "recovering" | "opened";
  delivery: Delivery;
  stopRecovery?: () => void;
  completeSnapshot?: boolean;
  confirm: (() => void) | undefined;
  open: (chat: SideChat) => void;
};

export const sideChatStarts = perConnection(() =>
  createStore<ReadonlyMap<string, Start>>(() => new Map()),
);

/** An acknowledgement or a queue snapshot can arrive before the reconnect inventory commits. */
function recoverChild(
  connection: ClientConnection,
  start: Start,
  recipient: AgentSessionIdentityLike | null,
) {
  if (start.stopRecovery) return;
  const { queryClient } = connection;
  const parentKey = agentChatKey(start.parent);
  const openIfPresent = () => {
    const chat = cachedSideChats(queryClient, start.parent).find(
      (candidate) =>
        candidate.id === start.childId &&
        agentChatKey(candidate.parent) === parentKey &&
        sideChatIdentity(candidate).runnerId === start.runnerId &&
        (!recipient || matchesAgentSessionIdentity(sideChatIdentity(candidate), recipient)),
    );
    if (!chat) return false;
    start.stopRecovery?.();
    delete start.stopRecovery;
    if (!recipient)
      start.delivery = start.hasQuestion
        ? { kind: "removed" }
        : { kind: "accepted", recipient: sideChatIdentity(chat) };
    start.phase = "opened";
    start.open(chat);
    settleStart(connection, start);
    return true;
  };
  if (openIfPresent()) return;
  const { queryKey } = sideChatInventoryOptions(start.parent);
  start.stopRecovery = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "removed" && !(event.type === "updated" && event.action.type === "success"))
      return;
    if (!matchQuery({ queryKey, exact: true }, event.query)) return;
    if (event.type === "removed") {
      start.stopRecovery?.();
      delete start.stopRecovery;
    } else if (
      !openIfPresent() &&
      start.completeSnapshot &&
      event.action.type === "success" &&
      !event.action.manual &&
      !recipient
    ) {
      start.delivery = { kind: "removed" };
      settleStart(connection, start);
    }
  });
}

function settleStart(connection: ClientConnection, start: Start) {
  const { phase, delivery } = start;
  if (phase === "requesting") return;
  if (delivery.kind === "pending") {
    if (phase === "recovering" && start.completeSnapshot) recoverChild(connection, start, null);
    return;
  }
  if (delivery.kind === "removed") start.stopRecovery?.();
  else if (phase === "recovering") return recoverChild(connection, start, delivery.recipient);
  if (delivery.kind === "queued") return;

  const starts = sideChatStarts(connection);
  const next = new Map(starts.getState());
  next.delete(agentChatKey(start.parent));
  starts.setState(next, true);
  if (delivery.kind === "accepted") start.confirm?.();
}

function deliveryFromEvent(
  { parent, runnerId, submissionId, delivery }: Start,
  envelope: AgentSessionLiveEnvelope,
): Delivery | undefined {
  if (delivery.kind === "accepted") return;
  const recipient = delivery.kind === "queued" ? delivery.recipient : undefined;
  const matches = (ref: AgentSessionLiveRef) =>
    ref.workspaceId === parent.workspaceId &&
    ref.runnerId === runnerId &&
    (!recipient || matchesAgentSessionIdentity(recipient, ref));
  const submitted = (entry: { submissionId: string }) => entry.submissionId === submissionId;
  switch (envelope.type) {
    case "snapshot": {
      if (envelope.workspaceId !== parent.workspaceId || envelope.runnerId !== runnerId) return;
      const ack = envelope.submissionAcknowledgements?.find(
        (entry) => submitted(entry) && matches(entry.ref),
      );
      if (ack) return { kind: "accepted", recipient: ack.ref };
      const queue = envelope.messageQueues.find(
        (queue) => matches(queue.target) && queue.entries.some(submitted),
      );
      if (queue) return { kind: "queued", recipient: queue.target };
      if (recipient && envelope.isConnectionSnapshot) return { kind: "removed" };
      return;
    }
    case "submission_acknowledged": {
      const ack = envelope.acknowledgement;
      if (submitted(ack) && matches(ack.ref)) return { kind: "accepted", recipient: ack.ref };
      return;
    }
    case "transcript_event": {
      const { event } = envelope;
      if (
        isAcceptedUserMessage(event) &&
        event.submissionId === submissionId &&
        matches(event.sessionRef)
      )
        return { kind: "accepted", recipient: event.sessionRef };
      return;
    }
    case "message_queue_updated": {
      const { target, entries } = envelope.queue;
      if (!matches(target)) return;
      if (entries.some(submitted)) return { kind: "queued", recipient: target };
      if (recipient) return { kind: "removed" };
    }
  }
}

export function observeSideChatDelivery(
  connection: ClientConnection,
  envelope: AgentSessionLiveEnvelope,
) {
  for (const start of sideChatStarts(connection).getState().values()) {
    const delivery = deliveryFromEvent(start, envelope);
    if (delivery) {
      start.stopRecovery?.();
      delete start.stopRecovery;
      start.delivery = delivery;
    } else if (
      start.phase === "recovering" &&
      envelope.type === "snapshot" &&
      envelope.isConnectionSnapshot &&
      envelope.workspaceId === start.parent.workspaceId &&
      envelope.runnerId === start.runnerId
    ) {
      start.completeSnapshot = true;
    } else continue;
    settleStart(connection, start);
  }
}

async function prepareQuestion(
  connection: ClientConnection,
  parent: AgentChatRef,
  expectedActive: HandoffNativeSession & AgentSessionIdentityLike,
  model: AgentModelSelection | null | undefined,
  draft: AgentChatComposerDraft,
  submissionId: string,
) {
  const currentSessionId = formatSessionId(
    parent.kind === "workspace_session"
      ? { kind: "workspace", workspaceSessionId: parent.sessionId }
      : {
          kind: "task",
          taskId: parent.taskId,
          externalSessionId: expectedActive.externalSessionId,
        },
  );
  const question = await resolveDraftSessionReferences({
    scope: { workspaceId: parent.workspaceId, currentSessionId },
    queryClient: connection.queryClient,
    draft,
  });
  const { runnerId, runtimeKind, runtimeProfileId, workingDirectory } = expectedActive;
  const cached = connection.queryClient.getQueryData<CachedRuntimeCatalog>(
    runtimeCatalogQueryKeys.catalog({
      runnerId,
      workspaceId: parent.workspaceId,
      runtimeKind,
      runtimeProfileId,
      workingDirectory,
    }),
  );
  const descriptor =
    cached?.models?.status === "available"
      ? findCatalogModel(cached.models.catalog, model ?? null)
      : null;
  const parts = await resolveAgentChatSendDraftParts({
    draft: await prepareSubmissionDraft(
      connection,
      {
        runnerId,
        workspaceId: parent.workspaceId,
        workingDirectory,
      },
      question,
    ),
    reusablePrompts: [],
    modelDescriptor: descriptor,
    supportsAttachments: !!descriptor?.attachmentSupport,
    stageAttachment: createAgentChatSendAttachmentStager(connection.stagedFiles.stage, runnerId),
    onInvalidAttachment: (reason) => {
      throw new Error(reason);
    },
  });
  if (!parts) throw new Error("Enter a question before starting the side chat.");
  return { submissionId, parts };
}

export async function startSideChat({
  connection,
  parent,
  expectedActive,
  model,
  open,
  draft,
  confirm,
  queues,
}: {
  connection: ClientConnection;
  parent: AgentChatRef;
  expectedActive: HandoffNativeSession & AgentSessionIdentityLike;
  model?: AgentModelSelection | null | undefined;
  open: (chat: SideChat) => void;
  draft?: AgentChatComposerDraft | undefined;
  confirm?: (() => void) | undefined;
  queues?: AgentMessageQueuesStore | null;
}) {
  const key = agentChatKey(parent);
  const starts = sideChatStarts(connection);
  if (starts.getState().has(key)) throw new Error("A side chat is already starting.");
  const start: Start = {
    runnerId: expectedActive.runnerId,
    childId: crypto.randomUUID(),
    hasQuestion: !!draft && draftHasMeaningfulContent(draft),
    parent,
    open,
    confirm,
    submissionId: crypto.randomUUID(),
    phase: "requesting",
    delivery: { kind: "pending" },
  };
  starts.setState(new Map(starts.getState()).set(key, start), true);
  const input: SideChatStart = {
    sideChatId: start.childId,
    parent,
    expectedActive: {
      ...handoffNativeSessionOf(expectedActive),
      runtimeProfileId: expectedActive.runtimeProfileId,
    },
  };
  let issued = false;
  try {
    if (draft && start.hasQuestion) {
      input.question = await prepareQuestion(
        connection,
        parent,
        expectedActive,
        model,
        draft,
        start.submissionId,
      );
    }
    issued = true;
    const { sideChat, delivery } = await connection.host.client.sideChatStart(input);
    const recipient = sideChatIdentity(sideChat);
    if (
      !delivery ||
      delivery.kind === "accepted" ||
      (delivery.kind === "acknowledged" && delivery.outcome === "accepted")
    )
      start.delivery = { kind: "accepted", recipient };
    else if (start.delivery.kind === "pending") start.delivery = { kind: "queued", recipient };

    start.phase = "opened";
    admitSideChat(connection.queryClient, sideChat);
    if (delivery?.kind === "queued" && start.delivery.kind === "queued")
      queues?.apply(delivery.queue);
    open(sideChat);
  } catch (cause) {
    if (start.phase === "opened") throw cause;
    start.phase = "recovering";
    if (issued && isOutcomeUnknown(cause)) {
      starts.setState(new Map(starts.getState()), true);
      connection.feedback.show("warning", "Side chat result unknown", {
        description:
          "Reconnect the original runner to check this start. Do not send the question again.",
      });
    } else if (start.delivery.kind !== "accepted") start.delivery = { kind: "removed" };
    throw cause;
  } finally {
    settleStart(connection, start);
  }
}

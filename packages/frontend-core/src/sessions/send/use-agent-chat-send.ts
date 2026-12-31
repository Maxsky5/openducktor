import type {
  AgentMessageSubmitMode,
  RuntimeDescriptor,
  RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  type AgentUserMessagePart,
  resolveRuntimeGoalAvailability,
  resolveRuntimeSteeringAvailability,
} from "@openducktor/core";
import { SideChatContext } from "../side-chats";
import { use, useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { AgentChatMessageQueueModel, AgentChatSend } from "./agent-chat.types";
import type {
  AgentChatComposerDraft,
  OutgoingComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import type { AgentChatSendResult } from "./agent-chat-send-result";
import { hasForegroundTurn, steersRunningTurn } from "./agent-chat-steering";
import { findRunningTurnModelEntry } from "../model-selection/model-selection-options";
import { MISSING_RUNTIME_REASON } from "./agent-message-send-policy";
import { useAgentMessageQueue } from "../session-store-hooks";
import { useAgentOperationsContext, useHostRuntimeStatusContext } from "../session-contexts";
import type {
  AgentChatMessage,
  AgentMessageSendOptions,
  AgentSessionIdentity,
} from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import {
  type AgentChatSendDraftInput,
  createAgentChatSendAttachmentStager,
  draftToShownParts,
  prepareSubmissionDraft,
  submissionScope,
  resolveAgentChatSendDraftParts,
} from "./agent-chat-send-draft";
import { readRuntimeProfileStatus } from "../../lib/runtime-readiness";
import { useClientConnection } from "../../connection/client-connection-react";
import { useChatStart } from "../startup/use-chat-start";
import { resolveDraftSessionReferences } from "../../drafts/session-link-paste";
import type { SessionMentionScope } from "../composer/session-mentions";
import { assertGoalCommandAllowed, promoteTypedGoalCommand } from "../goals/goal-send-rules";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { restoreWorkflowEditorContext } from "../messages/workflow-editor-context-parts";

export type AgentChatResolvedTarget =
  | {
      readonly identity: AgentSessionIdentity;
      readonly sendOptions?: Omit<AgentMessageSendOptions, "mode">;
    }
  | {
      /** The launch handles the first send, so the composer must not send it again. */
      readonly result: AgentChatSendResult;
      /** The session that the first send started. Its chat keeps the shown message. */
      readonly startedSession?: AgentSessionIdentity;
    };

type AgentChatSendTargetOptions = {
  /** True when the delivery steers the active turn rather than starting or queuing a new turn. */
  readonly steersRunningTurn?: boolean;
};

/** What differs between chat kinds: how a chat finds its session and reports a failure. */
export type AgentChatSendTarget = {
  /** Runs when a send starts. The function that it returns runs when the send ends. */
  readonly onSendStart?: () => () => void;
  /**
   * The chat that a first message starts a session in, and the model of that session. The key stays
   * the same in the new session. A chat that always has a session leaves it out.
   */
  readonly newChat?: { readonly key: string; readonly model: AgentModelSelection | null };
  /** False while the chat cannot take a message, for example while its model saves. */
  readonly canSend: (options?: AgentChatSendTargetOptions) => boolean;
  /** Captures the selected recipient before attachment staging starts. */
  readonly capture: () => () => boolean;
  /** Returns a recipient or a completed launch result. Null keeps the draft. */
  readonly resolve: (
    parts: AgentUserMessagePart[],
    options?: AgentChatSendTargetOptions,
  ) => Promise<AgentChatResolvedTarget | null>;
  /** Shows a failure in the chat. Without it, the composer reports the failure. */
  readonly onFailure?: (cause: Error) => void;
};

type UseAgentChatSendArgs = {
  draftRunnerId?: string | null | undefined;
  identity: AgentSessionIdentity | null;
  /** The runtime profile of the session. Its version decides on goals and steering. */
  runtimeProfileId: RuntimeProfileId | null | undefined;
  workspaceId: string | null;
  runtimeDescriptor: RuntimeDescriptor | null;
  /** Resolves the model of the running turn. */
  modelCatalog: AgentModelCatalog | null;
  /** The session transcript. */
  messages: readonly AgentChatMessage[] | undefined;
  runningTurnSelection?: AgentModelSelection | null | undefined;
  isSessionWorking: boolean;
  foregroundTurnActive?: boolean | undefined;
  isWaitingInput: boolean;
  /** The model that a new turn uses. */
  selectedModelDescriptor: AgentModelCatalog["models"][number] | null | undefined;
  /** The content rules of the composer, which also apply to an edited queued message. */
  draftRules: Pick<AgentChatSendDraftInput, "reusablePrompts" | "supportsAttachments"> & {
    /** The session mention scope of the composer, or null without session mentions. */
    sessionMentionScope: SessionMentionScope | null;
  };
  sendAgentMessage: AgentOperationsContextValue["sendAgentMessage"];
  target: AgentChatSendTarget;
  handoff?: AgentChatSend["handoff"];
  /**
   * Changes the parts of each message that the user sends or edits, before the send. The workflow
   * editor chat adds the open workflow here.
   */
  decorateParts?: ((parts: AgentUserMessagePart[]) => AgentUserMessagePart[]) | undefined;
};

const EMPTY_MESSAGES: readonly AgentChatMessage[] = [];

/** A first message whose start ended, until the user leaves its new session. */
type StartedChat = {
  firstMessage: AgentChatComposerDraft;
  chatKey: string;
  sessionKey: string;
};

/**
 * The first message of a chat that starts a session, while the chat or its new session shows. The
 * connection has it while the start runs. This view keeps it until the transcript has it.
 */
function useFirstMessage(identity: AgentSessionIdentity | null, chatKey: string | undefined) {
  const start = useChatStart(chatKey);
  const [startedChat, setStartedChat] = useState<StartedChat | null>(null);
  const sessionKey = identity ? agentSessionIdentityKey(identity) : null;
  const showsStartedSession = sessionKey !== null && startedChat?.sessionKey === sessionKey;
  const isStartedChat =
    startedChat?.chatKey === chatKey && (sessionKey === null || showsStartedSession);
  // A task that loses its session, as after a reset, must not show the message again.
  useLayoutEffect(() => {
    if (showsStartedSession) return () => setStartedChat(null);
  }, [showsStartedSession]);
  // The page can select the new session before the start ends.
  const pendingFirstMessage =
    start?.firstMessage ?? (isStartedChat ? (startedChat?.firstMessage ?? null) : null);
  return { pendingFirstMessage, setStartedChat };
}

/**
 * Sends the messages of a task or workspace chat, with its queue panel and steering rules. The
 * chat kind only supplies its `target`.
 */
export function useAgentChatSend({
  draftRunnerId,
  identity,
  runtimeProfileId,
  workspaceId,
  runtimeDescriptor,
  modelCatalog,
  messages,
  runningTurnSelection,
  isSessionWorking,
  foregroundTurnActive,
  isWaitingInput,
  selectedModelDescriptor,
  draftRules: { reusablePrompts, supportsAttachments, sessionMentionScope },
  sendAgentMessage,
  target,
  handoff,
  decorateParts,
}: UseAgentChatSendArgs): AgentChatSend {
  const literal = use(SideChatContext)?.kind === "delegated";
  const connection = useClientConnection();
  const { stageAttachment, queryClient, feedback, chatStarts } = connection;
  const runnerId = identity?.runnerId ?? draftRunnerId ?? null;
  const onInvalidAttachment = useCallback(
    (description: string) => feedback.show("warning", "Check the attachment", { description }),
    [feedback],
  );
  const stageSendAttachment = useMemo(
    () => createAgentChatSendAttachmentStager(stageAttachment, runnerId),
    [stageAttachment, runnerId],
  );
  // A send carries the current session references: links that are still text and chip titles.
  const resolveReferences = useCallback(
    async (draft: OutgoingComposerDraft): Promise<OutgoingComposerDraft> => {
      const resolved =
        literal || !sessionMentionScope?.directory
          ? draft
          : await resolveDraftSessionReferences({
              queryClient,
              scope: sessionMentionScope.directory,
              draft,
            });
      return prepareSubmissionDraft(
        connection,
        submissionScope(runnerId, sessionMentionScope),
        resolved,
      );
    },
    [queryClient, sessionMentionScope, connection, runnerId, literal],
  );
  const { manageAgentMessageQueue } = useAgentOperationsContext();
  const runtimeStatus = useHostRuntimeStatusContext(identity?.runnerId);
  const sessionRef = useMemo(
    () =>
      identity && workspaceId
        ? {
            runnerId: identity.runnerId,
            workspaceId,
            runtimeKind: identity.runtimeKind,
            workingDirectory: identity.workingDirectory,
            externalSessionId: identity.externalSessionId,
          }
        : null,
    [workspaceId, identity],
  );
  const queue = useAgentMessageQueue(sessionRef);
  const runtimeVersion = identity
    ? (readRuntimeProfileStatus(runtimeStatus, identity.runtimeKind, runtimeProfileId)?.version ??
      null)
    : null;

  // Without goals, a typed `/goal …` goes to the runtime as text.
  const typedGoalIsCommand =
    !literal &&
    runtimeDescriptor !== null &&
    resolveRuntimeGoalAvailability(runtimeDescriptor, runtimeVersion).available;

  const steerBlockedReason = useMemo((): string | null => {
    if (!identity) return null;
    if (!runtimeDescriptor) return MISSING_RUNTIME_REASON;
    const steering = resolveRuntimeSteeringAvailability(runtimeDescriptor, runtimeVersion);
    return steering.available ? null : steering.reason;
  }, [runtimeDescriptor, runtimeVersion, identity]);

  const runningTurnModel = useMemo(
    () => findRunningTurnModelEntry(modelCatalog, messages ?? EMPTY_MESSAGES, runningTurnSelection),
    [messages, modelCatalog, runningTurnSelection],
  );

  const messageQueue = useMemo((): AgentChatMessageQueueModel | null => {
    if (!identity) return null;
    return {
      queue,
      onAction: (action) => manageAgentMessageQueue(identity, action),
      onSaveEdit: async ({ submissionId, editId }, draft) => {
        const entry = queue?.entries.find((candidate) => candidate.submissionId === submissionId);
        if (!entry) throw new Error("This message is no longer in the queue.");
        const resolved = await resolveReferences(draft);
        const parts = await resolveAgentChatSendDraftParts({
          literal,
          draft: typedGoalIsCommand ? promoteTypedGoalCommand(resolved) : resolved,
          reusablePrompts,
          modelDescriptor: selectedModelDescriptor,
          supportsAttachments,
          stageAttachment: stageSendAttachment,
          onInvalidAttachment,
        });
        if (!parts) {
          throw new Error(
            "The edited message is empty or has content that this session cannot send.",
          );
        }
        // The editor leaves out the open workflow of a workflow editor chat message. An edit in
        // the workflow editor chat adds the workflow that is open now. An edit in another chat
        // keeps the original one, so the agent still knows which workflow the user had open.
        await manageAgentMessageQueue(identity, {
          kind: "save_edit",
          submissionId,
          editId,
          parts: literal
            ? parts
            : decorateParts
              ? decorateParts(parts)
              : restoreWorkflowEditorContext(entry.parts, parts),
        });
      },
    };
  }, [
    decorateParts,
    literal,
    typedGoalIsCommand,
    manageAgentMessageQueue,
    resolveReferences,
    selectedModelDescriptor,
    queue,
    reusablePrompts,
    identity,
    stageSendAttachment,
    onInvalidAttachment,
    supportsAttachments,
  ]);

  const { pendingFirstMessage, setStartedChat } = useFirstMessage(identity, target.newChat?.key);
  const hasActiveForegroundTurn = hasForegroundTurn({ foregroundTurnActive, isSessionWorking });
  const onSend = useCallback(
    async (draft: OutgoingComposerDraft, mode: AgentMessageSubmitMode) => {
      const steersTurn = !handoff?.selection && steersRunningTurn(mode, hasActiveForegroundTurn);
      if (
        !target.canSend({ steersRunningTurn: steersTurn }) ||
        isWaitingInput ||
        handoff?.blocked
      ) {
        return false;
      }
      const isCurrentRecipient = target.capture();
      if (!isCurrentRecipient()) return false;
      const endSend = target.onSendStart?.();
      const newChat = identity === null && !handoff?.selection ? target.newChat : undefined;
      const endStart =
        newChat && chatStarts.begin(newChat.key, { firstMessage: draft, model: newChat.model });
      let startedSession: AgentSessionIdentity | null = null;
      try {
        const prepareParts = async (): Promise<AgentUserMessagePart[] | null> => {
          const resolvedDraft = await resolveReferences(draft);
          if (!isCurrentRecipient()) return null;
          const resolvedParts = await resolveAgentChatSendDraftParts({
            literal,
            draft: resolvedDraft,
            reusablePrompts,
            // A steer joins the running turn, so the model of that turn checks the content.
            modelDescriptor:
              handoff?.selection?.descriptor ??
              (steersTurn ? runningTurnModel : selectedModelDescriptor),
            supportsAttachments: handoff?.selection?.supportsAttachments ?? supportsAttachments,
            stageAttachment: stageSendAttachment,
            onInvalidAttachment,
          });
          if (!resolvedParts || !isCurrentRecipient()) return null;
          const parts = !literal && decorateParts ? decorateParts(resolvedParts) : resolvedParts;
          // Without a session, the target refuses a system command with its own reason.
          if (identity && !handoff?.selection && !literal)
            assertGoalCommandAllowed(parts, runtimeDescriptor, runtimeVersion);
          return parts;
        };
        // A session shows the message before its files upload. A start or a handoff needs its parts.
        const showsAtOnce = identity !== null && !handoff?.selection;
        const parts = showsAtOnce
          ? draftToShownParts({ draft, literal, reusablePrompts })
          : await prepareParts();
        if (!parts) return false;
        if (handoff?.selection) return await handoff.send(parts);
        const resolved = await target.resolve(parts, { steersRunningTurn: steersTurn });
        if (!resolved) return false;
        if ("result" in resolved) {
          startedSession = resolved.startedSession ?? null;
          return resolved.result;
        }
        const receipt = await sendAgentMessage(resolved.identity, parts, {
          ...resolved.sendOptions,
          mode,
          ...(showsAtOnce && { prepareParts }),
          assertCanSubmit: (session) => {
            if (!isCurrentRecipient())
              throw new Error(
                "The original session is no longer selected. Reopen it to send your draft.",
              );
            resolved.sendOptions?.assertCanSubmit?.(session);
          },
        });
        return receipt !== null;
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        if (!target.onFailure) throw error;
        target.onFailure(error);
        return false;
      } finally {
        endSend?.();
        // A start without a session gives the draft back to the composer.
        if (newChat)
          setStartedChat(
            startedSession && {
              firstMessage: draft,
              chatKey: newChat.key,
              sessionKey: agentSessionIdentityKey(startedSession),
            },
          );
        endStart?.();
      }
    },
    [
      chatStarts,
      decorateParts,
      literal,
      hasActiveForegroundTurn,
      identity,
      isWaitingInput,
      resolveReferences,
      reusablePrompts,
      runningTurnModel,
      runtimeDescriptor,
      runtimeVersion,
      selectedModelDescriptor,
      sendAgentMessage,
      setStartedChat,
      stageSendAttachment,
      onInvalidAttachment,
      supportsAttachments,
      target,
      handoff,
    ],
  );

  const canSend =
    !handoff?.blocked &&
    target.canSend({
      steersRunningTurn: !handoff?.selection && hasActiveForegroundTurn,
    });
  // Chats spread this into memoized composer models, so it changes only with its values.
  return useMemo(
    () => ({
      messageQueue,
      steerBlockedReason,
      runningTurnModel,
      canSend,
      typedGoalIsCommand,
      pendingFirstMessage,
      onSend,
      handoff,
    }),
    [
      canSend,
      messageQueue,
      onSend,
      pendingFirstMessage,
      runningTurnModel,
      steerBlockedReason,
      typedGoalIsCommand,
      handoff,
    ],
  );
}

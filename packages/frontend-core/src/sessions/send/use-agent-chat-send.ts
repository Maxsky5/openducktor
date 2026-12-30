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
import { use, useCallback, useMemo } from "react";
import type { AgentChatMessageQueueModel, AgentChatSend } from "./agent-chat.types";
import type { OutgoingComposerDraft } from "../../drafts/agent-chat-composer-draft";
import type { AgentChatSendResult } from "./agent-chat-send-result";
import { hasForegroundTurn, steersRunningTurn } from "./agent-chat-steering";
import { findRunningTurnModelEntry } from "../model-selection/model-selection-options";
import { MISSING_RUNTIME_REASON } from "./agent-message-send-policy";
import type { AsyncActivityTracker } from "../../lib/use-async-activity-tracker";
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
  prepareSubmissionDraft,
  modelMentionScope,
  resolveAgentChatSendDraftParts,
} from "./agent-chat-send-draft";
import { readRuntimeProfileStatus } from "../../lib/runtime-readiness";
import { useClientConnection } from "../../connection/client-connection-react";
import { resolveDraftSessionReferences } from "../../drafts/session-link-paste";
import type { SessionMentionScope } from "../composer/session-mentions";
import { assertGoalCommandAllowed, promoteTypedGoalCommand } from "../goals/goal-send-rules";
import { restoreWorkflowEditorContext } from "../messages/workflow-editor-context-parts";

export type AgentChatResolvedTarget =
  | {
      readonly identity: AgentSessionIdentity;
      readonly sendOptions?: Omit<AgentMessageSendOptions, "mode">;
    }
  | {
      /** The launch handles the first send, so the composer must not send it again. */
      readonly result: AgentChatSendResult;
    };

type AgentChatSendTargetOptions = {
  /** True when the delivery steers the active turn rather than starting or queuing a new turn. */
  readonly steersRunningTurn?: boolean;
};

/** What differs between chat kinds: how a chat finds its session and reports a failure. */
export type AgentChatSendTarget = {
  /** Counts the sends of each chat context, so a chat still shows its sends after a switch. */
  readonly activity: AsyncActivityTracker;
  /** The chat context of this composer. */
  readonly activityKey: string;
  /** False while the chat cannot take a message, for example while its model saves. */
  readonly canSend: (options?: AgentChatSendTargetOptions) => boolean;
  /** Captures the selected recipient before attachment staging starts. */
  readonly capture: () => () => boolean;
  /** Returns a recipient or a completed launch result. Null keeps the draft. */
  readonly resolve: (
    parts: AgentUserMessagePart[],
    options?: AgentChatSendTargetOptions,
  ) => Promise<AgentChatResolvedTarget | null>;
  /** Turns a failure into the composer result. Without it, the composer gets the failure. */
  readonly onFailure?: (cause: Error) => AgentChatSendResult;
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
  const { stageAttachment, queryClient, feedback } = connection;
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
        runnerId,
        resolved,
        modelMentionScope(sessionMentionScope),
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
      const activity = target.activity.begin(target.activityKey);
      try {
        const resolvedDraft = await resolveReferences(draft);
        if (!isCurrentRecipient()) return false;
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
        if (!resolvedParts || !isCurrentRecipient()) return false;
        const parts = !literal && decorateParts ? decorateParts(resolvedParts) : resolvedParts;
        if (handoff?.selection) return await handoff.send(parts);
        // Without a session, the target refuses a system command with its own reason.
        if (identity && !literal)
          assertGoalCommandAllowed(parts, runtimeDescriptor, runtimeVersion);
        const resolved = await target.resolve(parts, { steersRunningTurn: steersTurn });
        if (!resolved) return false;
        if ("result" in resolved) return resolved.result;
        await sendAgentMessage(resolved.identity, parts, {
          ...resolved.sendOptions,
          mode,
          assertCanSubmit: (session) => {
            if (!isCurrentRecipient())
              throw new Error(
                "The original session is no longer selected. Reopen it to send your draft.",
              );
            resolved.sendOptions?.assertCanSubmit?.(session);
          },
        });
        return true;
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        if (!target.onFailure) throw error;
        return target.onFailure(error);
      } finally {
        activity.finish();
      }
    },
    [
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
      stageSendAttachment,
      onInvalidAttachment,
      supportsAttachments,
      target,
      handoff,
    ],
  );

  const isSending = target.activity.isActive(target.activityKey);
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
      isSending,
      canSend,
      typedGoalIsCommand,
      onSend,
      handoff,
    }),
    [
      canSend,
      isSending,
      messageQueue,
      onSend,
      runningTurnModel,
      steerBlockedReason,
      typedGoalIsCommand,
      handoff,
    ],
  );
}

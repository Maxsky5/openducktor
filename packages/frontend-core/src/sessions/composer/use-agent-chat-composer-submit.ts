import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { isChildChat, SideChatContext, type SideChatScope } from "../side-chats";
import { sideChatQuestion } from "../side-chat-model";
import { type RefObject, use, useCallback, useLayoutEffect, useRef } from "react";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "../../drafts/agent-chat-composer-message-parts";
import {
  draftSteerBlockedReason,
  hasForegroundTurn,
  steersRunningTurn,
} from "../send/agent-chat-steering";
import { promoteTypedGoalCommand } from "../goals/goal-send-rules";
import type { AgentChatSend } from "../send/agent-chat.types";
import { type ComposerFailure, describeComposerFailure } from "./composer-failure";
import type { ComposerPredictionModel } from "./composer-prediction";
import type { useAgentChatComposerDraftState } from "./use-agent-chat-composer-draft-state";

/** The chat state that one submit reads when it starts. */
export type ComposerSubmitModel = {
  isSessionWorking: boolean;
  /** True while the session runs a turn in the foreground. */
  foregroundTurnActive?: boolean | undefined;
  /** True when the submit sends a typed `/goal` as the command. When false, it sends the text. */
  typedGoalIsCommand: boolean;
  onSend: AgentChatSend["onSend"];
  draftScope: { key: string };
  steerBlockedReason: string | null;
  runningTurnModel: AgentModelCatalog["models"][number] | null;
  handoff?: AgentChatSend["handoff"];
  /** A send answers the prediction of the last turn, so it never shows again for that turn. */
  composerPrediction?: Pick<ComposerPredictionModel, "suppress"> | null | undefined;
};

type DraftState = Pick<
  ReturnType<typeof useAgentChatComposerDraftState>,
  | "createSubmittedDraftSnapshot"
  | "clearSubmittedDraft"
  | "restoreSubmittedDraft"
  | "setDisplayedDraft"
>;

type UseAgentChatComposerSubmitArgs = {
  sideChats?: SideChatScope | undefined;
  model: ComposerSubmitModel;
  draftState: DraftState;
  /** The latest draft, which the composer updates on each edit before it renders. */
  draftRef: RefObject<AgentChatComposerDraft>;
  settingsReady: boolean;
  /** The composer policy flags. A steer checks `sendInputBlocked`, a default send the other. */
  sendInputBlocked: boolean;
  defaultSendDisabled: boolean;
  /** Shows a failure of the user's send. Each client shows it in its own way. */
  reportError: (failure: ComposerFailure) => void;
  /** Runs after the composer clears the draft and when it restores a failed draft. */
  onDraftReplaced: () => void;
  /** Runs when the composer clears the draft of a send. */
  onSent?: (() => void) | undefined;
};

/**
 * Sends the composer draft. The composer shows an empty draft at once. A failed send restores the
 * draft, unless the user typed a newer one, and reports the failure.
 */
export function useAgentChatComposerSubmit({
  model,
  sideChats,
  draftState,
  draftRef,
  settingsReady,
  sendInputBlocked,
  defaultSendDisabled,
  reportError,
  onDraftReplaced,
  onSent,
}: UseAgentChatComposerSubmitArgs): (mode: AgentMessageSubmitMode) => Promise<void> {
  const context = use(SideChatContext);
  const scope = sideChats ?? context;
  const modelRef = useRef(model);
  const settingsReadyRef = useRef(settingsReady);
  const sendInputBlockedRef = useRef(sendInputBlocked);
  const defaultSendDisabledRef = useRef(defaultSendDisabled);
  // A second tap can come before the composer renders the cleared draft, so it reads the same
  // draft again. A draft that a running send took is not sent a second time.
  const sendingDraftRef = useRef<AgentChatComposerDraft | null>(null);
  useLayoutEffect(() => {
    modelRef.current = model;
    settingsReadyRef.current = settingsReady;
    sendInputBlockedRef.current = sendInputBlocked;
    defaultSendDisabledRef.current = defaultSendDisabled;
  }, [defaultSendDisabled, model, sendInputBlocked, settingsReady]);
  const {
    createSubmittedDraftSnapshot,
    clearSubmittedDraft,
    restoreSubmittedDraft,
    setDisplayedDraft,
  } = draftState;

  return useCallback(
    async (mode: AgentMessageSubmitMode): Promise<void> => {
      const submittedDraft = draftRef.current;
      if (submittedDraft === sendingDraftRef.current) return;
      const clearConfirmedDraft = (snapshot: ReturnType<typeof createSubmittedDraftSnapshot>) => {
        clearSubmittedDraft(snapshot);
        if (modelRef.current.draftScope.key !== snapshot.key || draftRef.current !== submittedDraft)
          return;
        setDisplayedDraft(createEmptyComposerDraft());
        onDraftReplaced();
        onSent?.();
      };
      const question = scope?.kind === "delegated" ? null : sideChatQuestion(submittedDraft);
      if (question) {
        try {
          if (!scope) throw new Error("Send a first message before you start a side chat.");
          if (isChildChat(scope)) throw new Error("Side chats cannot start side chats.");
          const snapshot = createSubmittedDraftSnapshot(submittedDraft);
          sendingDraftRef.current = submittedDraft;
          await scope.start(question, () => clearConfirmedDraft(snapshot));
        } catch (error) {
          reportError(
            describeComposerFailure(error instanceof Error ? error : new Error(String(error)), {
              title: "Could not start side chat",
              attachmentNames: (question.attachments ?? []).map((item) => item.name),
            }),
          );
        } finally {
          if (sendingDraftRef.current === submittedDraft) sendingDraftRef.current = null;
        }
        return;
      }
      if (!settingsReadyRef.current) return;
      const handoff = modelRef.current.handoff;
      const isHandoff = handoff?.selection !== undefined;
      const steersTurn = !isHandoff && steersRunningTurn(mode, hasForegroundTurn(modelRef.current));
      if (steersTurn ? sendInputBlockedRef.current : defaultSendDisabledRef.current) {
        return;
      }
      const submitDraft = modelRef.current.onSend;
      // The pending items, such as review comments, join only a regular message. So a typed `/goal`
      // becomes the command before `onSend` adds them. A failed send restores the typed text.
      const outgoingDraft = modelRef.current.typedGoalIsCommand
        ? promoteTypedGoalCommand(submittedDraft)
        : submittedDraft;
      const steerBlockedReason = steersTurn
        ? draftSteerBlockedReason(outgoingDraft, modelRef.current)
        : null;
      if (steerBlockedReason) {
        reportError({
          kind: "failed",
          title: "Cannot steer this message",
          message: steerBlockedReason,
        });
        return;
      }
      sendingDraftRef.current = submittedDraft;
      modelRef.current.composerPrediction?.suppress();
      const submittedSnapshot = createSubmittedDraftSnapshot(submittedDraft);
      if (!isHandoff) {
        clearSubmittedDraft(submittedSnapshot);
        setDisplayedDraft(createEmptyComposerDraft());
        onDraftReplaced();
        onSent?.();
      }
      /** Puts the failed draft back, unless the user opened another chat or typed a newer draft. */
      const restoreFailedDraft = (): void => {
        const showsDraft =
          modelRef.current.draftScope.key === submittedSnapshot.key &&
          !draftHasMeaningfulContent(draftRef.current);
        restoreSubmittedDraft(submittedSnapshot);
        if (showsDraft) onDraftReplaced();
      };
      const reportSendFailure = (error: Error) => {
        reportError(
          describeComposerFailure(error, {
            title: "Could not send message",
            attachmentNames: (submittedDraft.attachments ?? []).map(
              (attachment) => attachment.name,
            ),
          }),
        );
      };
      try {
        const result = await submitDraft(outgoingDraft, mode);
        if (isHandoff) {
          const settleDraft = (committed: boolean) => {
            if (!committed) return;
            clearConfirmedDraft(submittedSnapshot);
            handoff.releaseLocalDraft();
          };
          if (result !== true && result !== false) {
            if (result.kind === "handoff_pending")
              void result.settled.then(settleDraft).catch(reportSendFailure);
            else reportSendFailure(result.error);
          } else settleDraft(result);
          return;
        }
        if (result !== true && result !== false) {
          if (result.kind === "recover_draft") {
            restoreSubmittedDraft(submittedSnapshot, result);
            reportSendFailure(result.error);
          }
          return;
        }
        if (!result) restoreFailedDraft();
      } catch (error) {
        reportSendFailure(error instanceof Error ? error : new Error(String(error)));
        if (!isHandoff) restoreFailedDraft();
      } finally {
        // A failed send restores this draft, and the user can send it again.
        if (sendingDraftRef.current === submittedDraft) sendingDraftRef.current = null;
      }
    },
    [
      clearSubmittedDraft,
      createSubmittedDraftSnapshot,
      draftRef,
      onDraftReplaced,
      onSent,
      reportError,
      restoreSubmittedDraft,
      scope,
      setDisplayedDraft,
    ],
  );
}

import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  type ComposerPolicy,
  hasComposerSendContent,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import type { ComposerFailure } from "@openducktor/frontend-core/sessions/composer/composer-failure";
import type { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import { useAgentChatComposerSubmit } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-submit";
import { type RefObject, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useStableCallback } from "@/lib/use-stable-callback";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { didFocusStayOnWaitAnchor } from "./agent-chat-composer-autofocus";
import type { ComposerSubmitKey } from "./composer-editor/composer-keymap";
import type { ComposerState } from "./composer-state";
import { useSteerQueuedMessages } from "./use-steer-queued-messages";

const reportSendError = (failure: ComposerFailure): void => {
  toast.error(failure.title, { description: failure.message });
};

/** Sends the draft from the Send button, a command, or the keys of the editor. */
export function useComposerSend({
  model: { conversation, delivery, displayedSessionKey, draftScope },
  composerState,
  draftState,
  draftRef,
  primaryMode,
  settingsReady,
  policy,
  focusEditor,
}: {
  model: AgentChatComposerModel;
  composerState: ComposerState;
  draftState: ReturnType<typeof useAgentChatComposerDraftState>;
  /** The latest draft, which the composer updates on each edit before it renders. */
  draftRef: RefObject<AgentChatComposerDraft>;
  primaryMode: AgentMessageSubmitMode;
  settingsReady: boolean;
  policy: Pick<ComposerPolicy, "sendInputBlocked" | "defaultSendDisabled">;
  focusEditor: () => void;
}) {
  const focusAtSendRef = useRef<Element | null>(null);
  /** A send ends later, so the focus stays where the user moved it since. */
  const handleDraftReplaced = useCallback((): void => {
    if (didFocusStayOnWaitAnchor(focusAtSendRef.current, document.activeElement)) focusEditor();
  }, [focusEditor]);
  const submitModel = useMemo(
    () => ({
      ...composerState,
      displayedSessionKey,
      draftScope,
      onSend: (...message: Parameters<typeof delivery.onSend>) => {
        conversation?.scrollToBottomOnSend();
        return delivery.onSend(...message);
      },
    }),
    [composerState, conversation, delivery, displayedSessionKey, draftScope],
  );
  const submitDraft = useAgentChatComposerSubmit({
    model: submitModel,
    draftState,
    draftRef,
    settingsReady,
    sendInputBlocked: policy.sendInputBlocked,
    defaultSendDisabled: policy.defaultSendDisabled,
    reportError: reportSendError,
    onDraftReplaced: handleDraftReplaced,
  });
  const submitAs = useCallback(
    (mode: AgentMessageSubmitMode): void => {
      focusAtSendRef.current = document.activeElement;
      void submitDraft(mode);
    },
    [submitDraft],
  );
  const steerQueuedMessages = useSteerQueuedMessages();
  const submitFromEditor = useStableCallback((key: ComposerSubmitKey): void => {
    const alternateMode = primaryMode === "default" ? "steer" : "default";
    const mode = key === "primary" ? primaryMode : alternateMode;
    // A steer from the keyboard without content steers the queued messages instead.
    if (mode === "steer" && !hasComposerSendContent(draftRef.current, delivery.pendingSendItems)) {
      // Until settings load, the composer cannot tell which key steers.
      if (settingsReady) steerQueuedMessages({ ...composerState, displayedSessionKey });
      return;
    }
    submitAs(mode);
  });
  const submit = useCallback((): void => submitAs(primaryMode), [primaryMode, submitAs]);
  return { submit, submitFromEditor };
}

import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import {
  type ComposerPolicy,
  hasComposerSendContent,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import type { ComposerFailure } from "@openducktor/frontend-core/sessions/composer/composer-failure";
import { useAgentChatComposerSubmit } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-submit";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { useStableCallback } from "@/lib/use-stable-callback";
import { didFocusStayOnWaitAnchor } from "./agent-chat-composer-autofocus";
import type { ComposerSubmitKey } from "./composer-editor/composer-editor.types";
import type { ComposerState } from "./composer-state";
import type { ComposerDraft } from "./use-composer-draft";
import { useSteerQueuedMessages } from "./use-steer-queued-messages";

const reportSendError = (failure: ComposerFailure): void => {
  toast.error(failure.title, { description: failure.message });
};

/** Sends the draft from the Send button, a command, or the keys of the editor. */
export function useComposerSend({
  composerState,
  draft: { state: draftState, latestRef },
  primaryMode,
  settingsReady,
  policy,
  focusEditor,
}: {
  composerState: ComposerState;
  draft: ComposerDraft;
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
  const submitDraft = useAgentChatComposerSubmit({
    model: composerState,
    draftState,
    draftRef: latestRef,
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
    if (
      mode === "steer" &&
      !hasComposerSendContent(latestRef.current, composerState.pendingSendItems)
    ) {
      // Until settings load, the composer cannot tell which key steers.
      if (settingsReady) steerQueuedMessages(composerState);
      return;
    }
    submitAs(mode);
  });
  const submit = useCallback((): void => submitAs(primaryMode), [primaryMode, submitAs]);
  return { submit, submitFromEditor };
}

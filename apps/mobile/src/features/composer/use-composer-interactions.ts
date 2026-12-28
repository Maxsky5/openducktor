import type { AgentModelAttachmentSupport } from "@openducktor/core";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { useSessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import { useCallback, useMemo } from "react";
import { resolveAttachmentPickers } from "./composer-attachments";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import type { HardwareNavigationEvent } from "../../../modules/openducktor-keyboard";
import { resolveHardwareEnter, suggestionRowsForEnter } from "./hardware-enter";
import { useAttachmentPickers } from "./use-attachment-pickers";
import type { useComposerDraftEditor } from "./use-composer-draft-editor";
import { useComposerSuggestions, usePullRequestSuggestions } from "./use-composer-suggestions";
import { useCaretTrigger, useSuggestionPicking } from "./use-suggestion-keys";
import type { SessionMentions } from "./use-session-mentions";

type ComposerPromptInput = ReturnType<typeof useSessionPromptInput>;

type ComposerEditor = ReturnType<typeof useComposerDraftEditor>;

/**
 * Shared mobile composer interactions: input focus, `@`/`/`/`$` trigger detection and suggestions,
 * attachment pickers, and hardware keyboard Enter handling.
 */
export function useComposerInteractions({
  draft,
  editor,
  promptInput,
  runtimeSupportsAttachments,
  selectingModel,
  attachmentSupport,
  steerAttachmentSupport,
  isInputDisabled,
  attachmentsEnabled,
  sendDisabled,
  onSend,
  pullRequestSource,
  sessionMentions,
  prediction = null,
}: {
  draft: AgentChatComposerDraft;
  editor: ComposerEditor;
  promptInput: ComposerPromptInput;
  runtimeSupportsAttachments?: boolean;
  selectingModel?: boolean;
  attachmentSupport: AgentModelAttachmentSupport | null | undefined;
  steerAttachmentSupport?: AgentModelAttachmentSupport | undefined;
  isInputDisabled: boolean;
  attachmentsEnabled: boolean;
  sendDisabled: boolean;
  onSend: () => void;
  /** Where `#` finds pull requests, or null for a composer without a workspace. */
  pullRequestSource: PullRequestPickerSource | null;
  sessionMentions: SessionMentions;
  /**
   * The prediction that the empty composer offers, or null. While no suggestion list shows,
   * hardware Tab accepts it and Escape dismisses it.
   */
  prediction?: ComposerPredictionModel | null;
}) {
  const { applyStructuralEdit, addAttachments, acceptPrediction } = editor;

  // The prompt input builds `support` on each render, so the trigger reads its flags.
  const { supportsFileSearch, supportsSubagentReferences, supportsSkillReferences } =
    promptInput.support;
  const supportsSlashCommands = promptInput.slashCommands.supportsSlashCommands;
  const supportsPullRequestReferences = pullRequestSource !== null;
  const sessionMentionScope = sessionMentions.scope;
  const supportsSessionOrModelMentions = sessionMentionScope !== null;
  const hasSessionMentionContext = sessionMentionScope?.directory?.context != null;
  const triggerSupport = useMemo(
    () => ({
      // Reusable prompts of the host settings are slash commands too, as on desktop.
      supportsSlashCommands,
      supportsFileSearch,
      supportsSubagentReferences,
      supportsSkillReferences,
      supportsPullRequestReferences,
      supportsSessionOrModelMentions,
      hasSessionMentionContext,
    }),
    [
      hasSessionMentionContext,
      supportsFileSearch,
      supportsPullRequestReferences,
      supportsSessionOrModelMentions,
      supportsSkillReferences,
      supportsSlashCommands,
      supportsSubagentReferences,
    ],
  );
  const { focused, onFocusChange, trigger, dismiss } = useCaretTrigger({
    draft,
    editor,
    disabled: isInputDisabled,
    support: triggerSupport,
  });
  const catalogSuggestions = useComposerSuggestions(trigger, promptInput, sessionMentionScope);
  const suggestions = usePullRequestSuggestions(trigger, pullRequestSource) ?? catalogSuggestions;
  const picking = useSuggestionPicking({ trigger, suggestions, dismiss, applyStructuralEdit });
  const { pickActive } = picking;

  const effectiveSupportsAttachments =
    runtimeSupportsAttachments ?? promptInput.support.supportsAttachments;
  const pickers = useMemo(
    () =>
      resolveAttachmentPickers({
        runtimeSupportsAttachments: effectiveSupportsAttachments,
        selectingModel,
        support: attachmentSupport,
        steerSupport: steerAttachmentSupport,
      }),
    [attachmentSupport, effectiveSupportsAttachments, steerAttachmentSupport, selectingModel],
  );
  const attachmentPickers = useAttachmentPickers({
    pickers,
    support: attachmentSupport,
    steerSupport: steerAttachmentSupport,
    enabled: attachmentsEnabled,
    onAdd: addAttachments,
  });

  const onHardwareEnter = useCallback(
    ({ nativeEvent }: { nativeEvent: { shift: boolean } }) => {
      const action = resolveHardwareEnter({
        shift: nativeEvent.shift,
        suggestionRows: suggestionRowsForEnter(trigger, suggestions),
        sendAllowed: !sendDisabled,
      });
      if (action === "pick_suggestion") pickActive();
      if (action === "send") onSend();
    },
    [onSend, pickActive, sendDisabled, suggestions, trigger],
  );

  const pickingNavigation = picking.onHardwareNavigation;
  // A prediction shows only in an empty draft, so no suggestion list is open with it. Tab accepts
  // it, Escape dismisses it, and the arrow keys do nothing.
  const onHardwareNavigation = useCallback(
    (event: HardwareNavigationEvent) => {
      if (!prediction) {
        pickingNavigation(event);
        return;
      }
      const { key } = event.nativeEvent;
      if (key === "tab") acceptPrediction();
      else if (key === "escape") prediction.suppress();
    },
    [acceptPrediction, pickingNavigation, prediction],
  );

  return {
    focused,
    onFocusChange,
    trigger,
    suggestions,
    pickSuggestion: picking.pickSuggestion,
    pickers,
    attachmentPickers,
    onHardwareEnter,
    activeSuggestionIndex: picking.activeSuggestionIndex,
    navigationKeys: prediction ? ("all" as const) : picking.navigationKeys,
    onHardwareNavigation,
  };
}

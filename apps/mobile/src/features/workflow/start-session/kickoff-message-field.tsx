import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { HardwareKeyboardView } from "../../../../modules/openducktor-keyboard";
import { ComposerSuggestionList } from "@/features/composer/composer-suggestion-list";
import { ComposerTextField } from "@/features/composer/composer-text-field";
import { useComposerDraftEditor } from "@/features/composer/use-composer-draft-editor";
import { useModelSuggestions } from "@/features/composer/use-composer-suggestions";
import { useSessionMentions } from "@/features/composer/use-session-mentions";
import { useCaretTrigger, useFormSuggestions } from "@/features/composer/use-suggestion-keys";
import { FormField } from "@/ui/form-rows";
import { useFontScale } from "@/ui/window-metrics";

const MODEL_TRIGGER = {
  supportsSlashCommands: false,
  supportsFileSearch: false,
  supportsSubagentReferences: false,
  supportsSkillReferences: false,
  supportsPullRequestReferences: false,
  supportsSessionOrModelMentions: true,
};

export function KickoffMessageField({
  draft,
  scope,
  commitDraft,
  disabled,
  error,
  revealEditor,
}: {
  draft: AgentChatComposerDraft;
  scope: SessionMentionScope;
  commitDraft: (draft: AgentChatComposerDraft) => void;
  disabled: boolean;
  error: string | null;
  revealEditor: (focused: boolean) => void;
}) {
  const editor = useComposerDraftEditor({
    fontScale: useFontScale(),
    draft,
    commitDraft,
    sessionMentions: useSessionMentions(scope, draft),
  });
  const { focused, onFocusChange, trigger, dismiss } = useCaretTrigger({
    draft,
    editor,
    disabled,
    support: MODEL_TRIGGER,
  });
  const suggestions = useModelSuggestions(scope, trigger);
  const keys = useFormSuggestions(editor, trigger, suggestions, dismiss);
  return (
    <FormField label="First message" error={error}>
      {trigger && (
        <View style={styles.suggestions}>
          <ComposerSuggestionList
            trigger={trigger}
            suggestions={suggestions}
            activeIndex={keys.activeSuggestionIndex}
            supportsSubagentReferences={false}
            onPick={keys.pickSuggestion}
          />
        </View>
      )}
      <View
        style={[styles.field, focused && styles.focused, error && styles.invalid]}
        onLayout={() => revealEditor(focused)}
      >
        <HardwareKeyboardView
          enabled={focused && trigger !== null}
          navigationKeys={keys.navigationKeys}
          onHardwareEnter={keys.onHardwareEnter}
          onHardwareNavigation={keys.onHardwareNavigation}
        >
          <ComposerTextField
            layout={editor.layout}
            editable={!disabled}
            placeholder="Type @ to mention a model"
            accessibilityLabel="First message"
            accessibilityHint={error}
            minHeight={trigger ? 64 : 120}
            maxHeight={trigger ? 88 : 240}
            selectionRequest={editor.selectionRequest}
            onChangeText={editor.changeText}
            onSelectionChange={editor.select}
            onFocusChange={onFocusChange}
          />
        </HardwareKeyboardView>
      </View>
    </FormField>
  );
}

const styles = StyleSheet.create((theme) => ({
  suggestions: { maxHeight: 180 },
  field: {
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.input,
    backgroundColor: theme.colors.surface,
  },
  focused: { borderColor: theme.colors.tint, boxShadow: `0 0 0 3px ${theme.colors.tintSoft}` },
  invalid: { borderColor: theme.colors.red },
}));

import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { RoutineFormModel } from "@openducktor/frontend-core/routines/use-routine-form";
import { type ReactElement, useMemo } from "react";
import { toast } from "sonner";
import type { ComposerCatalog } from "@/components/features/agents/agent-chat/composer-editor/composer-catalog";
import { ComposerEditor } from "@/components/features/agents/agent-chat/composer-editor/composer-editor";

/**
 * The prompt with the files, commands, skills, and models of the runner. A saved prompt is text, and
 * the host resolves no subagent in a text, so the field does not offer subagents.
 */
export function RoutinePromptField({
  id,
  draft,
  promptInput,
  mentionScope,
  error,
  disabled,
  onChange,
}: {
  id: string;
  draft: AgentChatComposerDraft;
  promptInput: RoutineFormModel["promptInput"];
  mentionScope: RoutineFormModel["mentionScope"];
  error: string | undefined;
  disabled: boolean;
  onChange: (draft: AgentChatComposerDraft) => void;
}): ReactElement {
  const catalog = useMemo<ComposerCatalog>(
    () => ({
      ...promptInput,
      support: { ...promptInput.support, supportsSubagentReferences: false },
      goals: null,
      pullRequestSource: null,
      sessionMentionScope: mentionScope,
    }),
    [mentionScope, promptInput],
  );
  return (
    // A `div` always matches the `read-only` variant of `FIELD_CHROME_CLASS_NAME`.
    <div className="rounded-md border border-field-border bg-card shadow-sm transition-colors focus-within:border-ring has-aria-invalid:border-destructive">
      <ComposerEditor
        draftKey={id}
        floatsMenus
        field={{
          id,
          "aria-label": "Prompt",
          "aria-invalid": error !== undefined,
          "aria-describedby": error ? `${id}-error` : undefined,
          className: "max-h-72 min-h-28",
          textClassName: "text-sm",
        }}
        draft={draft}
        onDraftChange={onChange}
        onAddFiles={() => toast.error("A Routine prompt cannot have attachments.")}
        onSubmit={null}
        placeholder="What the agent does at each run. Type @ for files, / for commands."
        disabled={disabled}
        catalog={catalog}
      />
    </div>
  );
}

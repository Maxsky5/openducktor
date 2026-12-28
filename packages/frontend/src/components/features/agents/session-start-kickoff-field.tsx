import { type JSX, useRef } from "react";
import { toast } from "sonner";
import { FIELD_CHROME_CLASS_NAME } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  AgentChatComposerEditor,
  type AgentChatComposerEditorCatalog,
} from "./agent-chat/agent-chat-composer-editor";
import { Button } from "@/components/ui/button";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  BLANK_KICKOFF_PROMPT_ERROR,
  type SessionStartKickoffDraft,
} from "@openducktor/frontend-core/sessions/start/use-session-start-kickoff-draft";

type SessionStartKickoffFieldProps = {
  draft: SessionStartKickoffDraft;
  disabled: boolean;
  loading: boolean | undefined;
  error: string | null | undefined;
  onRetry: (() => void) | undefined;
  /** The space above the field. The field closes it when Goal mode replaces the message. */
  className?: string | undefined;
};

// Both reveals clip their contents during the height animation. The menu opens above the field.
const reveal = "css-presence-reveal has-[[aria-expanded=true]]:overflow-visible!";

// A kickoff is plain text. Only model references have an exact target in that text.
const modelCatalog: Omit<AgentChatComposerEditorCatalog, "sessionMentionScope"> = {
  supportsSlashCommands: false,
  supportsFileSearch: false,
  supportsSkillReferences: false,
  supportsSubagentReferences: false,
  slashCommands: [],
  slashCommandsError: null,
  isSlashCommandsLoading: false,
  isMcpPromptsLoading: false,
  skills: [],
  skillsError: null,
  isSkillsLoading: false,
  subagents: [],
  subagentsError: null,
  isSubagentsLoading: false,
  retrySlashCommands: null,
  retrySkills: null,
  retrySubagents: null,
  onCatalogMenuOpen: () => {},
  searchFiles: async () => [],
  pullRequestSource: null,
};

export function SessionStartKickoffField({
  draft,
  disabled,
  loading,
  error,
  onRetry,
  className,
}: SessionStartKickoffFieldProps): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const field = {
    id: "kickoff-prompt",
    "aria-label": "First message",
    "aria-invalid": draft.invalid,
    "aria-describedby": draft.invalid ? "kickoff-prompt-error" : undefined,
  };
  return (
    <>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading first message…
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="text-sm text-destructive">
          {error}
          <Button type="button" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
      <CssPresenceReveal open={draft.hasPrompt} className={className} motionClassName={reveal}>
        <div className="flex items-center gap-2">
          <Switch
            id="customize-kickoff"
            checked={draft.enabled}
            disabled={disabled}
            onCheckedChange={draft.setEnabled}
          />
          <label htmlFor="customize-kickoff" className="text-sm font-medium">
            Customize first message
          </label>
        </div>
        <CssPresenceReveal
          open={draft.enabled}
          className="flex flex-col gap-1.5 pt-3"
          motionClassName={reveal}
        >
          <label htmlFor="kickoff-prompt" className="text-sm font-medium">
            First message
          </label>
          {draft.modelScope && draft.editor ? (
            <div
              className={cn(
                FIELD_CHROME_CLASS_NAME,
                "focus-within:border-ring [&_[data-composer-editor]]:min-h-32 [&_[data-composer-editor]]:text-sm",
              )}
            >
              <AgentChatComposerEditor
                field={field}
                editorRef={editorRef}
                draft={draft.editor}
                onDraftChange={draft.setEditor}
                onEditorInput={() => {}}
                onAddFiles={() =>
                  toast.error("The first message accepts only text and model mentions.")
                }
                onSend={null}
                placeholder="Type @ to mention a model"
                disabled={disabled}
                catalog={{ ...modelCatalog, sessionMentionScope: draft.modelScope }}
              />
            </div>
          ) : (
            <Textarea
              {...field}
              value={draft.text}
              disabled={disabled}
              rows={8}
              onChange={(event) => draft.setText(event.target.value)}
            />
          )}
          {draft.invalid ? (
            <p id="kickoff-prompt-error" role="alert" className="text-sm text-destructive">
              {BLANK_KICKOFF_PROMPT_ERROR}
            </p>
          ) : null}
        </CssPresenceReveal>
      </CssPresenceReveal>
    </>
  );
}

import { useMemo, useState } from "react";
import {
  type AgentChatComposerDraft,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { segmentsToUserMessageParts } from "../../drafts/agent-chat-composer-message-parts";
import type { SessionMentionScope } from "../composer/session-mentions";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";

export const BLANK_KICKOFF_PROMPT_ERROR = "Enter a first message.";

/** The kickoff prompt that the user can change before a start. */
export type SessionStartKickoffDraft = {
  hasPrompt: boolean;
  enabled: boolean;
  text: string;
  editor: AgentChatComposerDraft | null;
  modelScope: SessionMentionScope | null;
  invalid: boolean;
  /** The prompt that the start sends, or undefined when the launch has no kickoff prompt. */
  value: string | undefined;
  setEnabled: (enabled: boolean) => void;
  setText: (text: string) => void;
  setEditor: (editor: AgentChatComposerDraft) => void;
};

function kickoffText(editor: AgentChatComposerDraft): string {
  return segmentsToUserMessageParts(editor.segments)
    .map((part) => {
      if (part.kind !== "text")
        throw new Error("The first message accepts only text and model mentions.");
      return part.text;
    })
    .join("");
}

/**
 * A new request or a new open resets the draft to the resolved prompt. A prompt change keeps the
 * text, so a launch that hides its prompt for a while, as Goal mode does, gets the text back.
 */
export function useSessionStartKickoffDraft({
  requestId,
  open,
  prompt,
  checkout,
}: {
  requestId: string | undefined;
  open: boolean;
  prompt: string | undefined;
  checkout?: WorkspaceCheckoutRef | null | undefined;
}): SessionStartKickoffDraft {
  const [draft, setDraft] = useState<{
    requestId: string | undefined;
    open: boolean;
    enabled: boolean;
    editor: AgentChatComposerDraft | null;
  }>({ requestId, open, enabled: false, editor: null });
  if (draft.requestId !== requestId || draft.open !== open) {
    setDraft({ requestId, open, enabled: false, editor: null });
  }
  const modelScope = useMemo(
    () => (checkout ? { directory: null, modelCheckout: checkout } : null),
    [checkout],
  );
  const text = useMemo(() => (draft.editor ? kickoffText(draft.editor) : ""), [draft.editor]);
  const hasPrompt = Boolean(prompt?.trim());
  const resolvedPrompt = hasPrompt ? prompt : undefined;
  const setEditor = (editor: AgentChatComposerDraft) =>
    setDraft((current) => ({ ...current, editor }));
  return {
    hasPrompt,
    enabled: draft.enabled,
    text,
    editor: draft.editor,
    modelScope,
    invalid: hasPrompt && draft.enabled && !text.trim(),
    value: hasPrompt && draft.enabled ? text : resolvedPrompt,
    setEnabled: (enabled: boolean) =>
      setDraft((current) => ({
        ...current,
        enabled,
        editor: current.editor ?? { segments: [createTextSegment(prompt ?? "")] },
      })),
    setText: (next) => setEditor({ segments: [createTextSegment(next)] }),
    setEditor,
  };
}

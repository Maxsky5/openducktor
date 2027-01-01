import {
  type AgentChatComposerDraft,
  createFileReferenceSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { AgentChatComposerPromptRecall } from "../agent-chat-prompt-recall";
import type { ComposerCatalog } from "./composer-catalog";
import { ComposerEditor, type ComposerEditorHandle } from "./composer-editor";

/** A draft as text, with `[name]` for a file chip. */
const parseDraft = (text: string): AgentChatComposerDraft => ({
  segments: text.split(/(\[[^\]]+\])/).map((part) =>
    part.startsWith("[")
      ? createFileReferenceSegment({
          id: part,
          kind: "code",
          name: part.slice(1, -1),
          path: `src/${part.slice(1, -1)}`,
        })
      : createTextSegment(part),
  ),
  attachments: [],
});

const draftText = ({ segments }: AgentChatComposerDraft): string =>
  segments
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      return segment.kind === "file_reference" ? `[${segment.file.name}]` : `[${segment.kind}]`;
    })
    .join("");

const catalog: ComposerCatalog = {
  support: {
    supportsAttachments: true,
    runtimeSupportsSlashCommands: false,
    supportsFileSearch: true,
    supportsSkillReferences: false,
    supportsSubagentReferences: false,
  },
  goals: null,
  slashCommands: {
    supportsSlashCommands: false,
    slashCommands: [],
    slashCommandsError: null,
    isSlashCommandsLoading: false,
    isMcpPromptsLoading: false,
    retrySlashCommands: null,
  },
  skills: { skills: [], skillsError: null, isSkillsLoading: false, retrySkills: null },
  subagents: {
    subagents: [],
    subagentsError: null,
    isSubagentsLoading: false,
    retrySubagents: null,
  },
  searchFiles: async () => [{ id: "app", kind: "code", name: "app.ts", path: "src/app.ts" }],
  refreshCatalogIfStale: () => {},
  pullRequestSource: null,
  sessionMentionScope: null,
};

type ComposerFixture = {
  /** Shows a draft of its own chat, and gives the editor the focus. */
  open: (draftKey: string, text: string) => void;
  /** Changes the open draft from outside the editor. */
  change: (text: string) => void;
  setRecalledPrompt: (text: string) => void;
  text: () => string;
  sent: string[];
};

declare global {
  interface Window {
    composer: ComposerFixture;
  }
}

function Fixture(): ReactElement {
  const [shown, setShown] = useState({ draftKey: "first", draft: parseDraft("") });
  const editorRef = useRef<ComposerEditorHandle>(null);
  const draftRef = useRef(shown.draft);
  const recalledRef = useRef<AgentChatComposerDraft | null>(null);
  const [sent] = useState<string[]>([]);
  const [promptRecall] = useState<AgentChatComposerPromptRecall>(() => ({
    step: ({ isCaretOnEdgeLine }) =>
      recalledRef.current && isCaretOnEdgeLine()
        ? { kind: "show", draft: recalledRef.current }
        : { kind: "ignored" },
  }));
  const show = (next: typeof shown): void => {
    draftRef.current = next.draft;
    flushSync(() => setShown(next));
  };
  window.composer = {
    open: (draftKey, text) => {
      recalledRef.current = null;
      sent.length = 0;
      show({ draftKey, draft: parseDraft(text) });
      editorRef.current?.focus();
    },
    change: (text) => show({ draftKey: shown.draftKey, draft: parseDraft(text) }),
    setRecalledPrompt: (text) => {
      recalledRef.current = parseDraft(text);
    },
    text: () => draftText(draftRef.current),
    sent,
  };
  return (
    <ComposerEditor
      ref={editorRef}
      draftKey={shown.draftKey}
      draft={shown.draft}
      onDraftChange={(draft) => {
        draftRef.current = draft;
        setShown((current) => ({ ...current, draft }));
      }}
      onSubmit={() => sent.push(draftText(draftRef.current))}
      onAddFiles={() => {}}
      catalog={catalog}
      placeholder="Type a message"
      disabled={false}
      promptRecall={promptRecall}
    />
  );
}

const mount = document.getElementById("fixture");
if (!mount) throw new Error("The fixture page has no mount.");
createRoot(mount).render(
  <QueryClientProvider client={new QueryClient()}>
    <Fixture />
  </QueryClientProvider>,
);

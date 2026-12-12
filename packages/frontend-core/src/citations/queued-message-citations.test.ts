import { describe, expect, test } from "bun:test";
import type { WorkflowEditorChatContext } from "@openducktor/contracts";
import { appendTextToDraft } from "../drafts/agent-chat-composer-draft";
import {
  draftToSerializedText,
  draftToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "../drafts/agent-chat-composer-message-parts";
import {
  appendWorkflowEditorContextToParts,
  restoreWorkflowEditorContext,
} from "../sessions/messages/workflow-editor-context-parts";
import { formatCitationsBlock, type SentChatCitation } from "./chat-citation-block";
import {
  readQueuedMessage,
  readQueuedMessageEdit,
  withQueuedMessageCitations,
} from "./queued-message-citations";

const citations: SentChatCitation[] = [
  {
    source: { kind: "reply", messageId: "msg-1", textIndex: 0 },
    selector: { quote: "Run the build.", occurrence: 0 },
    markdown: "Run the build.",
    comment: "Which build?",
  },
];

/** The parts of a queued message that the composer sent with the citations block. */
const queuedParts = (text: string) =>
  draftToUserMessageParts(
    appendTextToDraft(
      userMessagePartsToComposerDraft([{ kind: "text", text }]),
      formatCitationsBlock(citations),
    ),
  );

describe("queued message edit", () => {
  test("edits only the text, and saves the citations block again at the end", () => {
    const parts = queuedParts("Explain this.");
    const edit = readQueuedMessageEdit(parts);
    expect(draftToSerializedText(edit.draft)).toBe("Explain this.");
    expect(edit.citations).toEqual(citations);

    const edited = appendTextToDraft(edit.draft, "And the tests.");
    const saved = draftToSerializedText(withQueuedMessageCitations(edited, edit.citations));
    expect(saved).toBe(
      draftToSerializedText(appendTextToDraft(edited, formatCitationsBlock(citations))),
    );
    expect(
      readQueuedMessageEdit(
        draftToUserMessageParts(withQueuedMessageCitations(edited, edit.citations)),
      ).citations,
    ).toEqual(citations);
  });

  test("reads the citations before the workflow editor context, which stays last on save", () => {
    const context: WorkflowEditorChatContext = {
      workflowId: "bug-fix",
      name: "Bug fix",
      source: "custom",
      hasDraft: true,
      version: null,
    };
    const parts = appendWorkflowEditorContextToParts(queuedParts("Explain this."), context);
    const edit = readQueuedMessageEdit(parts);
    expect(draftToSerializedText(edit.draft)).toBe("Explain this.");
    expect(edit.citations).toEqual(citations);

    const saved = restoreWorkflowEditorContext(
      parts,
      draftToUserMessageParts(withQueuedMessageCitations(edit.draft, edit.citations)),
    );
    expect(saved).toEqual(parts);
  });

  test("keeps a message without citations as it is", () => {
    const edit = readQueuedMessageEdit([{ kind: "text", text: "Plain." }]);
    expect(edit.citations).toEqual([]);
    expect(withQueuedMessageCitations(edit.draft, edit.citations)).toBe(edit.draft);
  });
});

describe("queued message", () => {
  test("keeps the references in place and drops the citations block", () => {
    const file = {
      kind: "file_reference" as const,
      file: { id: "f1", path: "src/app.ts", name: "app.ts", kind: "code" as const },
    };
    const block = formatCitationsBlock(citations);
    const message = readQueuedMessage([
      { kind: "text", text: "Read " },
      file,
      { kind: "text", text: ` now.\n\n${block}` },
    ]);
    expect(message).toEqual({
      parts: [{ kind: "text", text: "Read " }, file, { kind: "text", text: " now." }],
      citations,
    });
  });
});

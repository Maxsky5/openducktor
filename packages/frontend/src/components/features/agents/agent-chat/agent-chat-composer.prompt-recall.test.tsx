import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import type { ReactElement } from "react";
import { describe, expect, spyOn, test } from "bun:test";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import type { AgentChatComposerModel } from "./agent-chat.types";
import {
  AgentChatComposer,
  buildModel,
  typeIntoComposer,
} from "./agent-chat-composer-test-helpers";
import * as caretLineModule from "./agent-chat-composer-caret-line";
import {
  getCaretOffsetWithinElement,
  readEditableTextContent,
} from "./agent-chat-composer-selection";

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const COMPACT_SLASH_COMMAND = {
  id: "compact",
  trigger: "compact",
  title: "Compact",
  description: "Compact session",
  hints: [],
};

const buildComposerModel = (
  overrides: Partial<AgentChatComposerModel> = {},
): AgentChatComposerModel => ({
  ...buildModel(),
  draftScope: {
    key: "session-1",
    persistence: createMemoryDraftPersistence(),
  },
  slashCommands: [COMPACT_SLASH_COMMAND],
  ...overrides,
});

const typeInEditor = async (editor: HTMLElement, nextText: string): Promise<void> => {
  await act(async () => {
    typeIntoComposer(editor, nextText);
  });
};

describe("AgentChatComposer prompt recall", () => {
  test("sends two prompts, recalls both in order, moves forward, edits one, and sends it without altering earlier messages", async () => {
    // Happy DOM has no visual layout engine; assume single-line edge caret for this flow.
    const edgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(true);
    const messages: AgentChatMessage[] = [];
    const sentTexts: string[] = [];

    const onSend = async (draft: AgentChatComposerDraft) => {
      const text = draftToSerializedText(draft);
      sentTexts.push(text);
      messages.push({
        id: `user-${messages.length + 1}`,
        role: "user",
        content: text,
        timestamp: "2026-12-03T10:00:00.000Z",
      });
      return true;
    };

    const view = render(
      <AgentChatComposer
        model={buildComposerModel({
          onSend,
          readConversationMessages: () => messages,
        })}
      />,
    );

    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });

      // Send two prompts.
      await typeInEditor(editor, "First prompt");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(readEditableTextContent(editor)).toBe("");

      // Typing /compact opens the slash menu; Enter picks the command chip, then Enter sends it.
      await typeInEditor(editor, "/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("true");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(readEditableTextContent(editor)).toBe("");
      expect(sentTexts).toEqual(["First prompt", "/compact"]);

      // Recall newest ("/compact") without opening the slash menu.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyUp(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("false");

      // Caret sits at the end of the recalled prompt.
      const recalledSegment = editor.querySelector<HTMLElement>("[data-text-segment-id]");
      expect(recalledSegment).not.toBeNull();
      expect(getCaretOffsetWithinElement(recalledSegment!)).toBe("/compact".length);

      // Step older to "First prompt", and confirm another Up stays there.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("First prompt");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("First prompt");

      // Step forward with Down to "/compact", then to empty.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditableTextContent(editor)).toBe("/compact");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditableTextContent(editor)).toBe("");

      // Recall again, edit the recalled prompt, and verify it becomes a normal draft (Down no
      // longer clears it) before sending as a third message.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("First prompt");

      await typeInEditor(editor, "First prompt edited");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditableTextContent(editor)).toBe("First prompt edited");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(readEditableTextContent(editor)).toBe("");
      expect(sentTexts).toEqual(["First prompt", "/compact", "First prompt edited"]);
      expect(messages.map((message) => message.content)).toEqual([
        "First prompt",
        "/compact",
        "First prompt edited",
      ]);
    } finally {
      view.unmount();
      edgeSpy.mockRestore();
    }
  });

  test("ends recall on session switch and keeps the recalled text as a normal draft on return", async () => {
    const edgeSpy = spyOn(caretLineModule, "isComposerCaretOnEdgeLine").mockReturnValue(true);
    const sessionOneMessages: AgentChatMessage[] = [
      {
        id: "s1-u1",
        role: "user",
        content: "Session one prompt",
        timestamp: "2026-12-03T10:00:00.000Z",
      },
    ];
    const readConversationMessages = () => sessionOneMessages;

    const sessionOneModel = buildComposerModel({
      displayedSessionKey: "session-1",
      draftScope: { key: "session-1", persistence: createMemoryDraftPersistence() },
      readConversationMessages,
    });
    const sessionTwoModel = buildComposerModel({
      displayedSessionKey: "session-2",
      draftScope: { key: "session-2", persistence: createMemoryDraftPersistence() },
      readConversationMessages,
    });

    const view = render(<AgentChatComposer model={sessionOneModel} />);

    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("Session one prompt");

      // Switch to session 2, then return to session 1.
      view.rerender(<AgentChatComposer model={sessionTwoModel} />);
      expect(readEditableTextContent(editor)).toBe("");

      view.rerender(<AgentChatComposer model={sessionOneModel} />);
      expect(readEditableTextContent(editor)).toBe("Session one prompt");

      // Pressing Down does not clear it because recall ended when the session changed.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditableTextContent(editor)).toBe("Session one prompt");
    } finally {
      view.unmount();
      edgeSpy.mockRestore();
    }
  });

  test("does nothing on Up when the composer model has no conversation reader", async () => {
    const view = render(<AgentChatComposer model={buildComposerModel()} />);
    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditableTextContent(editor)).toBe("");
    } finally {
      view.unmount();
    }
  });
});

import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import type { ReactElement } from "react";
import { describe, expect, test } from "bun:test";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import type { AgentChatComposerModel } from "./agent-chat.types";
import {
  AgentChatComposer,
  buildModel,
  type ComposerModelOverrides,
  editorOf,
  typeIntoComposer,
} from "./agent-chat-composer-test-helpers";

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const COMPACT_SLASH_COMMAND = {
  id: "compact",
  trigger: "compact",
  title: "Compact",
  description: "Compact session",
  hints: [],
};

const buildComposerModel = (overrides: ComposerModelOverrides = {}): AgentChatComposerModel =>
  buildModel({
    draftScope: {
      key: "session-1",
      persistence: createMemoryDraftPersistence(),
    },
    ...overrides,
    promptInput: { slashCommands: { slashCommands: [COMPACT_SLASH_COMMAND] } },
  });

const conversationOf = (
  readMessages: () => readonly AgentChatMessage[],
): NonNullable<AgentChatComposerModel["conversation"]> => ({
  readMessages,
  scrollToBottomOnSend: () => {},
});

describe("AgentChatComposer prompt recall", () => {
  test("sends two prompts, recalls both in order, moves forward, edits one, and sends it without altering earlier messages", async () => {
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
          delivery: { onSend },
          conversation: conversationOf(() => messages),
        })}
      />,
    );

    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });

      // Send two prompts.
      typeIntoComposer(document.body, "First prompt");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(editor.textContent).toBe("");

      // Typing /compact opens the slash menu; Enter picks the command chip, then Enter sends it.
      typeIntoComposer(document.body, "/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("true");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(editor.textContent).toBe("");
      expect(sentTexts).toEqual(["First prompt", "/compact"]);

      // Recall newest ("/compact") without opening the slash menu.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyUp(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("false");

      // Caret sits at the end of the recalled prompt.
      const { selection, doc } = editorOf(document.body).state;
      expect(selection.head).toBe(doc.content.size - 1);

      // Step older to "First prompt", and confirm another Up stays there.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("First prompt");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("First prompt");

      // Step forward with Down to "/compact", then to empty.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(editor.textContent).toBe("/compact");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(editor.textContent).toBe("");

      // Recall again, edit the recalled prompt, and verify it becomes a normal draft (Down no
      // longer clears it) before sending as a third message.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("First prompt");

      typeIntoComposer(document.body, "First prompt edited");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(editor.textContent).toBe("First prompt edited");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(editor.textContent).toBe("");
      expect(sentTexts).toEqual(["First prompt", "/compact", "First prompt edited"]);
      expect(messages.map((message) => message.content)).toEqual([
        "First prompt",
        "/compact",
        "First prompt edited",
      ]);
    } finally {
      view.unmount();
    }
  });

  test("ends recall on session switch and keeps the recalled text as a normal draft on return", async () => {
    const sessionOneMessages: AgentChatMessage[] = [
      {
        id: "s1-u1",
        role: "user",
        content: "Session one prompt",
        timestamp: "2026-12-03T10:00:00.000Z",
      },
    ];
    const conversation = conversationOf(() => sessionOneMessages);

    const sessionOneModel = buildComposerModel({
      displayedSessionKey: "session-1",
      draftScope: { key: "session-1", persistence: createMemoryDraftPersistence() },
      conversation,
    });
    const sessionTwoModel = buildComposerModel({
      displayedSessionKey: "session-2",
      draftScope: { key: "session-2", persistence: createMemoryDraftPersistence() },
      conversation,
    });

    const view = render(<AgentChatComposer model={sessionOneModel} />);

    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("Session one prompt");

      // Switch to session 2, then return to session 1.
      view.rerender(<AgentChatComposer model={sessionTwoModel} />);
      expect(editor.textContent).toBe("");

      view.rerender(<AgentChatComposer model={sessionOneModel} />);
      expect(editor.textContent).toBe("Session one prompt");

      // Pressing Down does not clear it because recall ended when the session changed.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(editor.textContent).toBe("Session one prompt");
    } finally {
      view.unmount();
    }
  });

  test("does nothing on Up when the composer model has no conversation reader", async () => {
    const view = render(<AgentChatComposer model={buildComposerModel()} />);
    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(editor.textContent).toBe("");
    } finally {
      view.unmount();
    }
  });
});

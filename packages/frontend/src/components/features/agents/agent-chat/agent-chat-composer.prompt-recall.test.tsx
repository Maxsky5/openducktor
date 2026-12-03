import { describe, expect, spyOn, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  draftToSerializedText,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { AgentChatComposer } from "./agent-chat-composer-test-helpers";
import * as caretLineModule from "./agent-chat-composer-caret-line";
import {
  getCaretOffsetWithinElement,
  setCaretOffsetWithinElement,
} from "./agent-chat-composer-selection";
import { buildModelSelection } from "./agent-chat-test-fixtures";

const buildComposerModel = (
  overrides: Partial<AgentChatComposerModel> = {},
): AgentChatComposerModel => ({
  displayedSessionKey: "session-1",
  isInteractionEnabled: true,
  isReadOnly: false,
  readOnlyReason: null,
  steerBlockedReason: null,
  runningTurnModel: null,
  messageQueue: null,
  goalRow: null,
  goalRowScope: null,
  backgroundTasks: null,
  draftScope: {
    key: "session-1",
    persistence: null,
  },
  onSend: async () => true,
  isSending: false,
  isStarting: false,
  isSessionWorking: false,
  isWaitingInput: false,
  waitingInputPlaceholder: null,
  selectedModelSelection: buildModelSelection(),
  speed: null,
  isSelectionCatalogLoading: false,
  supportsAttachments: true,
  supportsSlashCommands: true,
  supportsFileSearch: true,
  supportsSkillReferences: false,
  supportsSubagentReferences: false,
  slashCommandCatalog: {
    commands: [
      {
        id: "compact",
        trigger: "compact",
        title: "Compact",
        description: "Compact session",
        hints: [],
      },
    ],
  },
  slashCommands: [
    {
      id: "compact",
      trigger: "compact",
      title: "Compact",
      description: "Compact session",
      hints: [],
    },
  ],
  slashCommandsError: null,
  isSlashCommandsLoading: false,
  skillCatalog: null,
  skills: [],
  skillsError: null,
  isSkillsLoading: false,
  subagentCatalog: null,
  subagents: [],
  subagentsError: null,
  isSubagentsLoading: false,
  retrySlashCommands: null,
  retrySkills: null,
  retrySubagents: null,
  onCatalogMenuOpen: () => {},
  searchFiles: async () => [],
  agentOptions: [{ value: "Hephaestus (Deep Agent)", label: "Hephaestus (Deep Agent)" }],
  modelPicker: {
    runtimes: [
      {
        descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
        isEnabledForFavorites: true,
        resource: {
          status: "ready",
          catalog: {
            runtime: OPENCODE_RUNTIME_DESCRIPTOR,
            models: [
              {
                id: "openai/gpt-5.3-codex",
                providerId: "openai",
                providerName: "OpenAI",
                modelId: "gpt-5.3-codex",
                modelName: "GPT-5.3 Codex",
                variants: ["high"],
              },
            ],
            defaultModelsByProvider: { openai: "gpt-5.3-codex" },
          },
        },
      },
    ],
    value: {
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5.3-codex",
    },
    selectionPolicy: { kind: "editable" },
    favoriteState: {
      favorites: [],
      isLoading: false,
      readError: null,
      isMutationPending: false,
      mutationError: null,
      canMutate: true,
      toggleFavorite: () => {},
      retryRead: () => {},
      retryMutation: () => {},
    },
    onValueChange: () => {},
    onOpenChange: () => {},
  },
  variantOptions: [{ value: "high", label: "high" }],
  onSelectAgent: () => {},
  onSelectVariant: () => {},
  accentColor: "#d97706",
  contextUsage: null,
  canStopSession: false,
  isResumingSession: false,
  onStopSession: () => {},
  composerFormRef: createRef<HTMLFormElement>(),
  composerEditorRef: createRef<HTMLDivElement>(),
  onComposerEditorInput: () => {},
  scrollToBottomOnSendRef: { current: null },
  ...overrides,
});

const readEditorText = (editor: HTMLElement): string =>
  (editor.textContent ?? "").replaceAll("\u200B", "");

const typeInEditor = async (editor: HTMLElement, nextText: string): Promise<void> => {
  const segment = editor.querySelector<HTMLElement>("[data-text-segment-id]");
  if (!segment) {
    throw new Error("Expected composer text segment");
  }
  await act(async () => {
    segment.textContent = nextText;
    setCaretOffsetWithinElement(segment, nextText.length);
    fireEvent.input(editor);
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
      expect(readEditorText(editor)).toBe("");

      // Typing /compact opens the slash menu; Enter picks the command chip, then Enter sends it.
      await typeInEditor(editor, "/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("true");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(readEditorText(editor)).toBe("");
      expect(sentTexts).toEqual(["First prompt", "/compact"]);

      // Recall newest ("/compact") without opening the slash menu.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyUp(editor, { key: "ArrowUp" });
      });
      expect(readEditorText(editor)).toBe("/compact");
      expect(editor.getAttribute("aria-expanded")).toBe("false");

      // Caret sits at the end of the recalled prompt.
      const recalledSegment = editor.querySelector<HTMLElement>("[data-text-segment-id]");
      expect(recalledSegment).not.toBeNull();
      expect(getCaretOffsetWithinElement(recalledSegment!)).toBe("/compact".length);

      // Step older to "First prompt", and confirm another Up stays there.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditorText(editor)).toBe("First prompt");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditorText(editor)).toBe("First prompt");

      // Step forward with Down to "/compact", then to empty.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditorText(editor)).toBe("/compact");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditorText(editor)).toBe("");

      // Recall again, edit the recalled prompt, and verify it becomes a normal draft (Down no
      // longer clears it) before sending as a third message.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditorText(editor)).toBe("First prompt");

      await typeInEditor(editor, "First prompt edited");
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditorText(editor)).toBe("First prompt edited");

      await act(async () => {
        fireEvent.keyDown(editor, { key: "Enter" });
      });
      expect(readEditorText(editor)).toBe("");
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
      draftScope: { key: "session-1", persistence: null },
      readConversationMessages,
    });
    const sessionTwoModel = buildComposerModel({
      displayedSessionKey: "session-2",
      draftScope: { key: "session-2", persistence: null },
      readConversationMessages,
    });

    const view = render(<AgentChatComposer model={sessionOneModel} />);

    try {
      const editor = screen.getByRole("combobox", { name: "Message composer" });

      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowUp" });
      });
      expect(readEditorText(editor)).toBe("Session one prompt");

      // Switch to session 2, then return to session 1.
      view.rerender(<AgentChatComposer model={sessionTwoModel} />);
      expect(readEditorText(editor)).toBe("");

      view.rerender(<AgentChatComposer model={sessionOneModel} />);
      expect(readEditorText(editor)).toBe("Session one prompt");

      // Pressing Down does not clear it because recall ended when the session changed.
      await act(async () => {
        fireEvent.keyDown(editor, { key: "ArrowDown" });
      });
      expect(readEditorText(editor)).toBe("Session one prompt");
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
      expect(readEditorText(editor)).toBe("");
    } finally {
      view.unmount();
    }
  });
});

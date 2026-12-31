import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { describe, expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { QueryProvider } from "@/test-utils/query-provider";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { AgentChatComposerEditor } from "./agent-chat-composer-editor";
import {
  AgentChatComposer,
  buildModel,
  typeIntoComposer,
} from "./agent-chat-composer-test-helpers";
import { readEditableTextContent } from "./agent-chat-composer-selection";

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const PREDICTION_TEXT = "Run the tests and fix any failures that show up in the host package";

const createPrediction = (
  overrides: Partial<ComposerPredictionModel> = {},
): ComposerPredictionModel => ({
  text: PREDICTION_TEXT,
  suppress: mock(() => {}),
  ...overrides,
});

const renderComposer = (overrides: Partial<AgentChatComposerModel> = {}) => {
  const onSend = mock(async () => true);
  const model: AgentChatComposerModel = {
    ...buildModel(),
    draftScope: { key: "session-1", persistence: createMemoryDraftPersistence() },
    onSend,
    ...overrides,
  };
  render(<AgentChatComposer model={model} />);
  return { onSend, editor: screen.getByRole("combobox", { name: "Message composer" }) };
};

const pressKey = async (editor: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    fireEvent.keyDown(editor, { key, ...init });
  });
};

describe("AgentChatComposer prediction", () => {
  test("shows the prediction with its hint in place of the placeholder", () => {
    const { editor } = renderComposer({ composerPrediction: createPrediction() });
    expect(screen.getByText(PREDICTION_TEXT)).toBeDefined();
    expect(screen.getByRole("button", { name: "Use suggested prompt" })).toBeDefined();
    expect(screen.queryByText("@ for files; / for commands")).toBeNull();
    expect(editor.getAttribute("aria-describedby")).not.toBeNull();
  });

  test.each(["Tab", "ArrowRight"])(
    "%s puts the prediction in the draft without a send",
    async (key) => {
      const { editor, onSend } = renderComposer({ composerPrediction: createPrediction() });
      await pressKey(editor, key);
      expect(readEditableTextContent(editor)).toBe(PREDICTION_TEXT);
      expect(onSend).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Use suggested prompt" })).toBeNull();
    },
  );

  test("a click on the hint puts the prediction in the draft", async () => {
    const { editor } = renderComposer({ composerPrediction: createPrediction() });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use suggested prompt" }));
    });
    expect(readEditableTextContent(editor)).toBe(PREDICTION_TEXT);
  });

  test("a press under a wrapped prediction focuses the editor", async () => {
    const { editor } = renderComposer({ composerPrediction: createPrediction() });
    const cell = editor.parentElement;
    if (!cell) throw new Error("The editor has no cell.");
    await act(async () => {
      editor.blur();
    });
    expect(document.activeElement).not.toBe(editor);
    await act(async () => {
      fireEvent.mouseDown(cell);
    });
    expect(document.activeElement).toBe(editor);
  });

  test("Escape dismisses the prediction of the turn", async () => {
    const prediction = createPrediction();
    const { editor } = renderComposer({ composerPrediction: prediction });
    await pressKey(editor, "Escape");
    expect(prediction.suppress).toHaveBeenCalledTimes(1);
    expect(readEditableTextContent(editor)).toBe("");
  });

  test("typed text hides the prediction, and an empty draft shows it again", async () => {
    const { editor } = renderComposer({ composerPrediction: createPrediction() });
    await act(async () => {
      typeIntoComposer(editor, "Ship it");
    });
    expect(screen.queryByText(PREDICTION_TEXT)).toBeNull();
    await act(async () => {
      typeIntoComposer(editor, "");
    });
    expect(screen.getByText(PREDICTION_TEXT)).toBeDefined();
  });

  test("a send suppresses the prediction of the turn", async () => {
    const prediction = createPrediction();
    const { editor, onSend } = renderComposer({ composerPrediction: prediction });
    await act(async () => {
      typeIntoComposer(editor, "Another request");
    });
    await pressKey(editor, "Enter");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(prediction.suppress).toHaveBeenCalledTimes(1);
  });
});

describe("AgentChatComposerEditor prediction", () => {
  test("an accept does not join the prediction to a draft that holds text", async () => {
    const onDraftChange = mock(() => {});
    const model = buildModel();
    render(
      <AgentChatComposerEditor
        draft={{ segments: [createTextSegment("Hi", "segment-1")], attachments: [] }}
        onDraftChange={onDraftChange}
        onAddFiles={() => {}}
        placeholder="Type a message"
        disabled={false}
        editorRef={model.composerEditorRef}
        onEditorInput={() => {}}
        onSend={() => {}}
        catalog={model}
        prediction={{ text: PREDICTION_TEXT, suppress: () => {} }}
      />,
    );
    const editor = screen.getByRole("combobox", { name: "Message composer" });
    await pressKey(editor, "Tab");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use suggested prompt" }));
    });
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(readEditableTextContent(editor)).toBe("Hi");
  });
});

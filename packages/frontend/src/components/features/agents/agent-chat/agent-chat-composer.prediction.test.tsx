import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { describe, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { act, fireEvent, render as renderView, screen } from "@testing-library/react";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { QueryProvider } from "@/test-utils/query-provider";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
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

describe("AgentChatComposer prediction height", () => {
  const offer = (sessionKey: string, composerPrediction: ComposerPredictionModel | null) => (
    <AgentChatComposer model={{ ...model, displayedSessionKey: sessionKey, composerPrediction }} />
  );
  const model: AgentChatComposerModel = {
    ...buildModel(),
    draftScope: { key: "session-1", persistence: createMemoryDraftPersistence() },
  };

  test("moves from the height on screen when a prediction comes or goes, and not for a session switch", () => {
    // The browser lays out the height of the content, then tells it to the observer of the cell.
    let contentHeight = 44;
    let showFrame = () => {};
    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class implements ResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.querySelector(":scope > [data-composer-editor]") === null) return;
        showFrame = () => {
          const size = [{ blockSize: contentHeight, inlineSize: 600 }];
          this.callback(
            [
              {
                target,
                contentRect: new DOMRect(0, 0, 600, contentHeight),
                borderBoxSize: size,
                contentBoxSize: size,
                devicePixelContentBoxSize: size,
              },
            ],
            this,
          );
        };
      }
      unobserve() {}
      disconnect() {}
    };
    const animate = spyOn(HTMLElement.prototype, "animate");
    const readStarts = () => {
      const starts = animate.mock.calls.flatMap(([keyframes]) =>
        Array.isArray(keyframes) && keyframes[1]?.height === "auto" ? [keyframes[0]?.height] : [],
      );
      animate.mockClear();
      return starts;
    };
    const dispose = restoreAfterTestBody(() => {
      animate.mockRestore();
      globalThis.ResizeObserver = originalResizeObserver;
    });
    try {
      const { rerender } = render(offer("session-1", null));
      const show = (
        height: number,
        sessionKey: string,
        prediction: ComposerPredictionModel | null,
      ) => {
        contentHeight = height;
        rerender(offer(sessionKey, prediction));
        showFrame();
        return readStarts();
      };
      showFrame();
      expect(show(92, "session-1", createPrediction())).toEqual(["44px"]);
      expect(show(44, "session-1", null)).toEqual(["92px"]);
      // The draft grows to more lines without motion. The prediction comes back when it is empty.
      expect(show(140, "session-1", null)).toEqual([]);
      expect(show(92, "session-1", createPrediction())).toEqual(["140px"]);
      expect(show(44, "session-2", createPrediction())).toEqual([]);
    } finally {
      dispose();
    }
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

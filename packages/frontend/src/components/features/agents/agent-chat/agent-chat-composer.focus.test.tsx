import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { describe, expect, onTestFinished, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  AgentChatComposer,
  buildModel,
  typeIntoComposer,
} from "./agent-chat-composer-test-helpers";

test("focuses the selected session editor when it becomes interactive", () => {
  const model = buildModel();
  const view = render(<AgentChatComposer model={{ ...model, isInteractionEnabled: false }} />, {
    wrapper: QueryProvider,
  });

  expect(document.activeElement === model.composerEditorRef.current).toBe(false);

  view.rerender(<AgentChatComposer model={model} />);

  expect(document.activeElement === model.composerEditorRef.current).toBe(true);
  view.unmount();
});

test("does not clear selection in another visible pane when a hidden composer becomes interactive, and focuses on reveal", () => {
  let shown = true;
  const hideListeners = new Set<() => void>();
  const showListeners = new Set<() => void>();
  const bus: SessionViewVisibilityBus = {
    isShown: () => shown,
    hideVersion: () => (shown ? 0 : 1),
    subscribeHide: (listener) => {
      hideListeners.add(listener);
      return () => hideListeners.delete(listener);
    },
    subscribeShow: (listener) => {
      showListeners.add(listener);
      return () => showListeners.delete(listener);
    },
  };
  const model = buildModel();
  const view = render(
    <QueryProvider>
      <p>Visible session transcript</p>
      <SessionViewVisibilityBusContext value={bus}>
        <AgentChatComposer model={{ ...model, isInteractionEnabled: false }} />
      </SessionViewVisibilityBusContext>
    </QueryProvider>,
  );

  act(() => {
    shown = false;
    for (const listener of hideListeners) listener();
  });

  const transcriptText = screen.getByText("Visible session transcript").firstChild;
  if (!transcriptText) throw new Error("Expected visible transcript text node.");
  const range = document.createRange();
  range.selectNodeContents(transcriptText);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  expect(document.getSelection()?.toString()).toBe("Visible session transcript");

  view.rerender(
    <QueryProvider>
      <p>Visible session transcript</p>
      <SessionViewVisibilityBusContext value={bus}>
        <AgentChatComposer model={model} />
      </SessionViewVisibilityBusContext>
    </QueryProvider>,
  );

  expect(document.getSelection()?.toString()).toBe("Visible session transcript");
  expect(document.activeElement === model.composerEditorRef.current).toBe(false);

  act(() => {
    shown = true;
    for (const listener of showListeners) listener();
  });

  expect(document.activeElement === model.composerEditorRef.current).toBe(true);
  document.getSelection()?.removeAllRanges();
  view.unmount();
});

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Sends "first" and returns with the send still pending and the focus effects of the send done. */
const startSend = async (submit: "enter" | "send button") => {
  const send = Promise.withResolvers<boolean>();
  const model = { ...buildModel(), onSend: () => send.promise };
  const view = render(
    <>
      <AgentChatComposer model={model} />
      <input aria-label="Other field" />
    </>,
    { wrapper: QueryProvider },
  );
  onTestFinished(view.unmount);
  const editor = model.composerEditorRef.current;
  if (!editor) throw new Error("Expected the composer editor.");
  typeIntoComposer(view.container, "first");
  if (submit === "enter") {
    fireEvent.keyDown(editor, { key: "Enter" });
  } else {
    const button = view.getByRole("button", { name: "Send message" });
    button.focus();
    fireEvent.click(button);
  }
  await waitFor(() => expect(editor.textContent).not.toContain("first"));
  await act(nextFrame);
  return {
    editor,
    otherField: view.getByLabelText("Other field"),
    typeNext: () => typeIntoComposer(view.container, "second message"),
    settle: async (accepted: boolean) => {
      await act(async () => send.resolve(accepted));
      await act(nextFrame);
    },
  };
};

const placeCaret = (editor: HTMLElement, offset: number): void => {
  const text = editor.querySelector("[data-text-segment-id]")?.firstChild;
  if (!text) throw new Error("Expected composer text.");
  getSelection()?.collapse(text, offset);
};

describe("focus after a send", () => {
  test.each(["enter", "send button"] as const)(
    "a send with %s puts the focus in the editor at once",
    async (submit) => {
      const { editor } = await startSend(submit);

      expect(editor.contains(document.activeElement)).toBe(true);
    },
  );

  test.each([
    { outcome: "accepted", accepted: true },
    { outcome: "failed", accepted: false },
  ])("a send that is $outcome leaves the focus in another field", async ({ accepted }) => {
    const { otherField, settle } = await startSend("enter");
    otherField.focus();

    await settle(accepted);

    expect(document.activeElement === otherField).toBe(true);
  });

  test.each([
    { outcome: "accepted", accepted: true },
    { outcome: "failed", accepted: false },
  ])("a send that is $outcome leaves the caret in the next message", async ({ accepted }) => {
    const { editor, settle, typeNext } = await startSend("enter");
    typeNext();
    placeCaret(editor, 6);

    await settle(accepted);

    expect(editor.textContent).toContain("second message");
    expect(getSelection()?.anchorOffset).toBe(6);
  });

  test("a failed send puts the caret at the end of the restored draft", async () => {
    const { editor, settle } = await startSend("enter");

    await settle(false);

    expect(editor.contains(document.activeElement)).toBe(true);
    expect(getSelection()?.anchorNode?.textContent).toBe("first");
    expect(getSelection()?.anchorOffset).toBe("first".length);
  });
});

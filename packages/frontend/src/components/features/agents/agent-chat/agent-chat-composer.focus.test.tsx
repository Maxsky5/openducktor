import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { expect, test } from "bun:test";
import { act, render, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatComposer, buildModel } from "./agent-chat-composer-test-helpers";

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

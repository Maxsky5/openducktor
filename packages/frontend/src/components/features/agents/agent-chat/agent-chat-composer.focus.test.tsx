import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { type ComponentProps, useLayoutEffect } from "react";
import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { createAgentChatDraftStore } from "@openducktor/frontend-core/drafts/agent-chat-draft-store";
import {
  draftToSerializedText,
  joinComposerDrafts,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { createScopedChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/scoped-chat-draft-persistence";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import { createMemoryClientStorage } from "@openducktor/frontend-core/platform/client-storage";
import { createWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import { describe, expect, onTestFinished, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { AgentChatComposer, buildModel, patchModel } from "./agent-chat-composer-test-helpers";
import {
  typeIntoComposer,
  getEditorRoot,
  composerText,
  editorOf,
  textBeforeCaret,
} from "./composer-editor/composer-editor.test-support";

test("focuses the selected session editor when it becomes interactive", () => {
  const model = buildModel();
  const view = render(
    <AgentChatComposer model={patchModel(model, { activity: { isInteractionEnabled: false } })} />,
    {
      wrapper: QueryProvider,
    },
  );

  expect(document.activeElement === getEditorRoot(view.container)).toBe(false);

  view.rerender(<AgentChatComposer model={model} />);

  expect(document.activeElement === getEditorRoot(view.container)).toBe(true);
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
        <AgentChatComposer
          model={patchModel(model, { activity: { isInteractionEnabled: false } })}
        />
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
  expect(document.activeElement === getEditorRoot(view.container)).toBe(false);

  act(() => {
    shown = true;
    for (const listener of showListeners) listener();
  });

  expect(document.activeElement === getEditorRoot(view.container)).toBe(true);
  document.getSelection()?.removeAllRanges();
  view.unmount();
});

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Sends "first" and returns with the send still pending and the focus effects of the send done. */
const startSend = async (submit: "enter" | "send button") => {
  const send = Promise.withResolvers<boolean>();
  const model = buildModel({ delivery: { onSend: () => send.promise } });
  const view = render(
    <>
      <AgentChatComposer model={model} />
      <input aria-label="Other field" />
    </>,
    { wrapper: QueryProvider },
  );
  onTestFinished(view.unmount);
  const editor = getEditorRoot(view.container);
  typeIntoComposer(view.container, "first");
  if (submit === "enter") {
    fireEvent.keyDown(editor, { key: "Enter" });
  } else {
    const button = view.getByRole("button", { name: "Send message" });
    act(() => button.focus());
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

/** Puts the caret after the first word of a one-line draft. */
const placeCaretAfter = (word: string): void => {
  act(() => void editorOf(document.body).commands.setTextSelection(1 + word.length));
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
    act(() => otherField.focus());

    await settle(accepted);

    expect(document.activeElement === otherField).toBe(true);
  });

  test.each([
    { outcome: "accepted", accepted: true, returned: "" },
    { outcome: "failed", accepted: false, returned: "first\n\n" },
  ])("a send that is $outcome keeps the caret in the next message", async (sent) => {
    const { accepted, returned } = sent;
    const { settle, typeNext } = await startSend("enter");
    typeNext();
    placeCaretAfter("second");

    await settle(accepted);

    expect(composerText(document.body)).toBe(`${returned}second message`);
    expect(textBeforeCaret(document.body)).toBe(`${returned}second`);
  });

  test("a failed send puts the caret at the end of the restored draft", async () => {
    const { editor, settle } = await startSend("enter");

    await settle(false);

    expect(editor.contains(document.activeElement)).toBe(true);
    expect(textBeforeCaret(document.body)).toBe("first");
  });

  test("an unsent message of an earlier view keeps the caret in the next message", async () => {
    const drafts = createAgentChatDraftStore({ storage: createMemoryClientStorage() });
    const chat = () => createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "chat-1");
    const persistence = chat();
    const model = buildModel({ draftScope: { key: "chat-1", persistence } });
    const view = render(<AgentChatComposer model={model} />, { wrapper: QueryProvider });
    onTestFinished(view.unmount);
    const editor = getEditorRoot(view.container);
    typeIntoComposer(view.container, "second message");
    editor.focus();
    placeCaretAfter("second");

    const unsent = { segments: [createTextSegment("first")], attachments: [] };
    const earlierView = chat();
    await act(async () => {
      earlierView.set(joinComposerDrafts(unsent, earlierView.hydrate()));
    });
    await act(nextFrame);

    expect(composerText(document.body)).toBe("first\n\nsecond message");
    expect(textBeforeCaret(document.body)).toBe("first\n\nsecond");
  });

  test("a first message that comes back late shows before the text of its open session", async () => {
    const drafts = createAgentChatDraftStore({ storage: createMemoryClientStorage() });
    const session = createWorkspaceSessionChatDraftPersistence(drafts, "workspace-1", "chat-1");
    const newChatDraft = drafts.openMemoryDraft("workspace-1", "planner");
    const newChat = createScopedChatDraftPersistence(drafts, newChatDraft, null);
    const send = Promise.withResolvers<AgentChatSendResult>();
    const model = buildModel({
      draftScope: { key: "planner", persistence: newChat },
      delivery: { onSend: () => send.promise },
    });
    // The page moves the draft after the effects of the composer.
    const Page = ({ model: shown }: ComponentProps<typeof AgentChatComposer>) => {
      const isStarted = shown.draftScope.startedFromKey !== undefined;
      useLayoutEffect(() => {
        if (isStarted)
          drafts.move(newChatDraft, { workspaceId: "workspace-1", workspaceSessionId: "chat-1" });
      }, [isStarted]);
      return <AgentChatComposer model={shown} />;
    };
    const view = render(<Page model={model} />, { wrapper: QueryProvider });
    onTestFinished(view.unmount);
    const editor = () => getEditorRoot(view.container);
    typeIntoComposer(view.container, "First message");
    fireEvent.keyDown(editor(), { key: "Enter" });
    await waitFor(() => expect(editor().textContent).not.toContain("First message"));
    typeIntoComposer(view.container, "Please review");

    // The page opens the saved session before the launch reports the refusal.
    view.rerender(
      <Page
        model={patchModel(model, {
          draftScope: { key: "chat-1", persistence: session, startedFromKey: "planner" },
        })}
      />,
    );
    editor().focus();
    placeCaretAfter("Please");
    await act(async () => send.reject(new Error("The runtime refused it.")));
    await act(nextFrame);

    const returned = "First message\n\n";
    expect(composerText(document.body)).toBe(`${returned}Please review`);
    expect(textBeforeCaret(document.body)).toBe(`${returned}Please`);

    typeIntoComposer(view.container, `${returned}Please review now`);
    expect(draftToSerializedText(session.hydrate())).toBe(`${returned}Please review now`);
  });

  test("a failed start puts the caret at the end of the first message of a new session", async () => {
    const send = Promise.withResolvers<boolean>();
    const model = buildModel({
      displayedSessionKey: "workspace-draft:1",
      delivery: { onSend: () => send.promise },
    });
    // The composer writes the next message in another draft while the session starts.
    const starting = patchModel(model, {
      draftScope: { key: "next", persistence: createMemoryDraftPersistence() },
    });
    const view = render(<AgentChatComposer model={model} />, { wrapper: QueryProvider });
    onTestFinished(view.unmount);
    const editor = getEditorRoot(view.container);
    typeIntoComposer(view.container, "first");
    fireEvent.keyDown(editor, { key: "Enter" });
    view.rerender(<AgentChatComposer model={starting} />);
    typeIntoComposer(view.container, "follow-up");
    editor.focus();
    placeCaretAfter("fol");

    await act(async () => {
      send.resolve(false);
      await send.promise;
      view.rerender(<AgentChatComposer model={model} />);
    });
    await act(nextFrame);

    expect(textBeforeCaret(document.body)).toBe("first");
  });
});

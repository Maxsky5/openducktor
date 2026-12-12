import { describe, expect, spyOn, test } from "bun:test";
import { createMemoryClientStorage } from "@openducktor/frontend-core/platform/client-storage";
import {
  appendWorkflowEditorContext,
  type WorkflowEditorChatContext,
} from "@openducktor/contracts";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToSerializedText } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  createEditorChatStore,
  decorateWithOpenWorkflow,
  workspaceChatOf,
} from "./editor-chat-store";

const openWorkflow = (workflowId: string, version: number | null): WorkflowEditorChatContext => ({
  workflowId,
  name: workflowId,
  source: "custom",
  hasDraft: version === null,
  version,
});

describe("editor chat store", () => {
  test("keeps the open session of each workspace", () => {
    const store = createEditorChatStore(createMemoryClientStorage());

    store.getState().selectSession("ws-1", "session-1");

    expect(workspaceChatOf(store.getState(), "ws-1").sessionId).toBe("session-1");
    expect(workspaceChatOf(store.getState(), "ws-2").sessionId).toBeUndefined();
  });

  test("a started session opens, and the next new chat starts empty with a new launch ID", () => {
    const store = createEditorChatStore(createMemoryClientStorage());
    const first = store.getState().newChatComposer("ws-1", 0);
    first.set({ segments: [createTextSegment("Add QA")], attachments: [] });
    store.getState().setNewChatModel("ws-1", {
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
    });
    const draftId = store.getState().newChatDraftId("ws-1");
    expect(store.getState().newChatDraftId("ws-1")).toBe(draftId);

    store.getState().openStartedSession("ws-1", "started");

    const chat = workspaceChatOf(store.getState(), "ws-1");
    expect(chat.sessionId).toBe("started");
    expect(chat.newChat).toMatchObject({ generation: 1, draftId: null, selectedModel: null });
    expect(store.getState().newChatDraftId("ws-1")).not.toBe(draftId);
    const next = store.getState().newChatComposer("ws-1", 1);
    expect(draftToSerializedText(next.hydrate())).toBe("");
    // The composer of the started chat no longer writes.
    first.set({ segments: [createTextSegment("Late")], attachments: [] });
    expect(draftToSerializedText(next.hydrate())).toBe("");
  });

  test("clears the new chat message only when it did not change after the send", () => {
    const store = createEditorChatStore(createMemoryClientStorage());
    const composer = store.getState().newChatComposer("ws-1", 0);
    const sent = composer.set({ segments: [createTextSegment("Sent")], attachments: [] });
    composer.set({ segments: [createTextSegment("Edited")], attachments: [] });

    expect(composer.clear({ onlyIfVersion: sent })).toBe(false);
    expect(composer.clear({ onlyIfVersion: composer.readVersion() })).toBe(true);
    expect(draftToSerializedText(composer.hydrate())).toBe("");
  });

  test("each message names the workflow that is open when it goes", () => {
    const store = createEditorChatStore(createMemoryClientStorage());
    const decorate = decorateWithOpenWorkflow(store);
    const text = [{ kind: "text" as const, text: "Explain it" }];

    expect(decorate(text)).toEqual(text);
    store.getState().setOpenWorkflow(openWorkflow("alpha", null));
    expect(decorate(text)).toEqual([
      {
        kind: "text",
        text: appendWorkflowEditorContext("Explain it", openWorkflow("alpha", null)),
      },
    ]);
    store.getState().setOpenWorkflow(openWorkflow("beta", 2));
    expect(decorate(text)).toEqual([
      { kind: "text", text: appendWorkflowEditorContext("Explain it", openWorkflow("beta", 2)) },
    ]);
  });

  test("each panel opens and closes on its own, and the device keeps both states", () => {
    const storage = createMemoryClientStorage();
    const store = createEditorChatStore(storage);
    expect([store.getState().outlineOpen, store.getState().open]).toEqual([true, false]);

    store.getState().togglePanel();
    expect([store.getState().outlineOpen, store.getState().open]).toEqual([true, true]);
    store.getState().toggleOutline();
    expect([store.getState().outlineOpen, store.getState().open]).toEqual([false, true]);

    const next = createEditorChatStore(storage);
    expect([next.getState().outlineOpen, next.getState().open]).toEqual([false, true]);
  });

  test("opening a session shows it on the Chat tab of the right panel", () => {
    const store = createEditorChatStore(createMemoryClientStorage());
    store.getState().showTab("details");

    store.getState().openSession("ws-1", "session-1");

    expect(store.getState().open).toBe(true);
    expect(store.getState().tab).toBe("chat");
    expect(workspaceChatOf(store.getState(), "ws-1").sessionId).toBe("session-1");
  });

  test("a saved state that cannot be read starts with the default panels and reports it", () => {
    const storage = createMemoryClientStorage();
    storage.setItem("openducktor:workflow-editor:panels:v1", '{"left":"yes"}');
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const store = createEditorChatStore(storage);

      expect([store.getState().outlineOpen, store.getState().open]).toEqual([true, false]);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });
});

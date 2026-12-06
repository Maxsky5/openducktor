import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage } from "../platform/client-storage";
import { CHAT_CITATION_STORAGE_MAX_BYTES } from "./chat-citation-storage";
import { createChatCitationStore, toChatCitationOwnerKey } from "./chat-citation-store";

const OWNER = toChatCitationOwnerKey({
  workspaceId: "workspace:1",
  externalSessionId: "session/1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
})!;
const SOURCE = { kind: "reply", messageId: "msg_1", textIndex: 0 } as const;
const noSchedule = () => () => {};

const createStore = (storage = createMemoryClientStorage()) =>
  createChatCitationStore({ storage, scheduleTask: noSchedule });

describe("chat citation store", () => {
  test("keeps quote and source and changes only the comment", () => {
    const store = createStore();
    const id = store.getState().addCitation(OWNER, {
      source: SOURCE,
      selector: { quote: "Step one.", occurrence: 0 },
      markdown: "Step one.",
    });
    store.getState().updateComment(OWNER, id, "Why?");
    expect(store.getState().getPendingCitations(OWNER)).toEqual([
      expect.objectContaining({ id, source: SOURCE, comment: "Why?" }),
    ]);
    store.getState().removeCitation(OWNER, id);
    expect(store.getState().getPendingCitations(OWNER)).toEqual([]);
  });

  test("locks a send, restores it on failure, and clears it on acceptance", () => {
    const store = createStore();
    const id = store.getState().addCitation(OWNER, {
      source: SOURCE,
      selector: { quote: "Step one.", occurrence: 0 },
      markdown: "Step one.",
    });
    const snapshot = store
      .getState()
      .getPendingCitations(OWNER)
      .map(({ id, revision }) => ({
        id,
        revision,
      }));
    const first = store.getState().beginSubmittingCitations(OWNER, snapshot)!;
    expect(() => store.getState().updateComment(OWNER, id, "Late")).toThrow("being sent");
    const laterId = store.getState().addCitation(OWNER, {
      source: SOURCE,
      selector: { quote: "Step two.", occurrence: 0 },
      markdown: "Step two.",
    });

    store.getState().restoreSubmittingCitations(first);
    expect(
      store
        .getState()
        .getPendingCitations(OWNER)
        .map((citation) => citation.id),
    ).toEqual([id, laterId]);

    const second = store.getState().beginSubmittingCitations(OWNER, snapshot)!;
    store.getState().completeSubmittingCitations(second);
    expect(
      store
        .getState()
        .getPendingCitations(OWNER)
        .map((citation) => citation.id),
    ).toEqual([laterId]);
  });

  test("restores saved citations for the same owner only", () => {
    const storage = createMemoryClientStorage();
    const first = createStore(storage);
    first.getState().addCitation(OWNER, {
      source: { kind: "reply", messageId: "msg-1", textIndex: 1 },
      selector: { quote: "Plan step.", occurrence: 2 },
      markdown: "Plan step.",
    });
    first.saveAll();

    const restored = createStore(storage);
    restored.getState().hydrate(OWNER);
    expect(restored.getState().getPendingCitations(OWNER)).toEqual([
      expect.objectContaining({
        source: { kind: "reply", messageId: "msg-1", textIndex: 1 },
        selector: { quote: "Plan step.", occurrence: 2 },
        markdown: "Plan step.",
        status: "pending",
      }),
    ]);

    const otherOwner = toChatCitationOwnerKey({
      workspaceId: "workspace:1",
      workspaceSessionId: "w",
    })!;
    storage.setItem(otherOwner, storage.getItem(OWNER)!);
    restored.getState().hydrate(otherOwner);
    expect(restored.getState().getPendingCitations(otherOwner)).toEqual([]);
    expect(storage.getItem(otherOwner)).toBeNull();
  });

  test("warns and keeps citations in memory when they are too large to save", () => {
    const storage = createMemoryClientStorage();
    const store = createStore(storage);
    store.getState().addCitation(OWNER, {
      source: SOURCE,
      selector: { quote: "x".repeat(CHAT_CITATION_STORAGE_MAX_BYTES), occurrence: 0 },
      markdown: "x".repeat(CHAT_CITATION_STORAGE_MAX_BYTES),
    });
    expect(() => store.saveAll()).toThrow("The cited passages are too large to save.");
    expect(store.getState().getPersistenceWarning(OWNER)).toBe("oversized");
    expect(store.getState().getPendingCitations(OWNER)).toHaveLength(1);
    expect(storage.getItem(OWNER)).toBeNull();
  });
});

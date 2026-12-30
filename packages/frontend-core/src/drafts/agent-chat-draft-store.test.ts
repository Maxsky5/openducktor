import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createTextSegment,
} from "./agent-chat-composer-draft";
import {
  AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES,
  type AgentChatDraftSessionIdentity,
  toAgentChatDraftStorageKey,
  writeAgentChatDraftToStorage,
} from "./agent-chat-draft-storage";
import { createMemoryClientStorage } from "../platform/client-storage";
import { deviceFileKey, memoryDeviceFiles } from "../platform/device-file";
import {
  type AgentChatDraftStore,
  type AgentChatDraftStoreOptions,
  ChatDraftTooLargeError,
  createAgentChatDraftStore,
} from "./agent-chat-draft-store";

const identity: AgentChatDraftSessionIdentity = {
  workspaceId: "workspace",
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-a",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
};

const buildDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, "text-1")],
  attachments: [],
});

const pdfDraft = (file: File, text = "with file"): AgentChatComposerDraft => ({
  ...buildDraft(text),
  attachments: [
    createComposerAttachment(
      { name: file.name, kind: "pdf", mime: file.type, file },
      "attachment-1",
    ),
  ],
});

const restoredFileText = async (draft: AgentChatComposerDraft) => {
  const file = await draft.attachments?.[0]?.source?.read();
  if (!(file instanceof File)) throw new Error("Missing file in the restored draft.");
  return file.text();
};

const createdStores: AgentChatDraftStore[] = [];

const testFiles = () => ({
  serverId: async () => "solo",
  store: memoryDeviceFiles(),
});

const createStore = (options: AgentChatDraftStoreOptions): AgentChatDraftStore => {
  const store = createAgentChatDraftStore(options);
  createdStores.push(store);
  return store;
};

afterEach(async () => {
  await Promise.all(createdStores.splice(0).map((store) => store.dispose()));
  jest.useRealTimers();
});

describe("agent chat draft store", () => {
  test("moves a task draft across runners and persists its file before removing the original", async () => {
    const options = { storage: createMemoryClientStorage(), deviceFiles: testFiles() };
    const original = createStore(options);
    original.set(
      identity,
      "task",
      pdfDraft(new File(["content"], "doc.pdf", { type: "application/pdf" })),
    );
    await original.saveAll();
    const moved = { ...identity, runnerId: crypto.randomUUID(), workingDirectory: "/other" };
    const owner = createStore(options);
    expect(await restoredFileText(owner.hydrate(moved, "task"))).toBe("content");
    await owner.saveAll();
    expect(options.storage.getItem(toAgentChatDraftStorageKey(identity))).toBeNull();
    expect(await restoredFileText(createStore(options).hydrate(moved, "task"))).toBe("content");
  });
  test("restores workspace chat text from storage after memory is reset", async () => {
    const storage = createMemoryClientStorage();
    const workspaceIdentity = { workspaceId: "workspace", workspaceSessionId: "saved-chat" };
    const draft = buildDraft("Unsent workspace chat");
    const firstStore = createStore({ storage });
    firstStore.set(workspaceIdentity, null, draft);
    await firstStore.flush(workspaceIdentity);
    expect(storage.getItem(toAgentChatDraftStorageKey(workspaceIdentity))).not.toBeNull();
    await firstStore.dispose();
    const store = createStore({ storage });
    expect(store.hydrate(workspaceIdentity, null)).toEqual(draft);
    store.clear(workspaceIdentity);
    expect(storage.getItem(toAgentChatDraftStorageKey(workspaceIdentity))).toBeNull();
  });

  test("keeps an open draft in memory if another window clears its saved copy", () => {
    const storage = createMemoryClientStorage();
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: buildDraft("persisted"),
      updatedAt: "2026-07-08T10:00:00.000Z",
    });
    const store = createStore({ storage, now: () => new Date("2026-07-08T10:00:01.000Z") });

    expect(store.hydrate(identity, "task-1")).toEqual(buildDraft("persisted"));
    storage.removeItem(toAgentChatDraftStorageKey(identity));
    expect(store.hydrate(identity, "task-1")).toEqual(buildDraft("persisted"));
  });

  test("saves only the latest edit after one second without typing", () => {
    jest.useFakeTimers();
    const storage = createMemoryClientStorage();
    const store = createStore({ storage });
    store.set(identity, "task-1", buildDraft("first"));
    jest.advanceTimersByTime(500);
    store.set(identity, "task-1", buildDraft("latest"));
    jest.advanceTimersByTime(999);
    expect(storage.length).toBe(0);
    jest.advanceTimersByTime(1);
    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toContain("latest");
  });

  test("saves after two seconds even when typing continues", () => {
    jest.useFakeTimers();
    const storage = createMemoryClientStorage();
    const store = createStore({ storage });
    store.set(identity, "task-1", buildDraft("first"));
    jest.advanceTimersByTime(750);
    store.set(identity, "task-1", buildDraft("second"));
    jest.advanceTimersByTime(750);
    store.set(identity, "task-1", buildDraft("latest"));
    jest.advanceTimersByTime(499);
    expect(storage.length).toBe(0);
    jest.advanceTimersByTime(1);
    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toContain("latest");
  });

  test("a moved draft has one text under both names, with its file", async () => {
    const store = createStore({ storage: createMemoryClientStorage(), deviceFiles: testFiles() });
    const start = { workspaceId: "workspace", workspaceSessionId: "start" };
    const session = { workspaceId: "workspace", workspaceSessionId: "session" };
    const text = (id: typeof start) =>
      store
        .hydrate(id, null)
        .segments.map((segment) => (segment.kind === "text" ? segment.text : ""));
    const changes: string[] = [];
    store.subscribeChanged(start, () => changes.push("start"));
    store.subscribeChanged(session, () => changes.push("session"));
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    store.set(start, null, pdfDraft(file, "And then"));

    store.move(start, session);
    store.move(start, session);
    expect([text(start), text(session)]).toEqual([["And then"], ["And then"]]);

    // The composer that still shows the start, and the one of the session, write one draft.
    changes.length = 0;
    store.set(start, null, pdfDraft(file, "And then more"));
    expect(text(session)).toEqual(["And then more"]);
    expect(changes.toSorted()).toEqual(["session", "start"]);

    expect(store.hydrate(session, null).attachments?.[0]?.file).toBe(file);
    store.clear(session);
    expect(text(start)).toEqual([""]);
  });

  test("a chat without a saved draft stays in memory until a session takes its draft", async () => {
    const storage = createMemoryClientStorage();
    const store = createStore({ storage, deviceFiles: testFiles() });
    const chat = store.openMemoryDraft("workspace", "planner");
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    store.set(chat, "task-1", pdfDraft(file, "And then"));
    await store.saveAll();
    expect(storage.length).toBe(0);
    // Each composer of the chat gets the same draft.
    expect(store.openMemoryDraft("workspace", "planner")).toEqual(chat);

    store.move(chat, identity);
    await store.saveAll();
    const saved = storage.getItem(toAgentChatDraftStorageKey(identity));
    expect(JSON.parse(saved ?? "null")).toMatchObject({ taskId: "task-1" });
    expect(store.hydrate(identity, "task-1").attachments?.[0]?.file).toBe(file);
    // The next chat starts empty, and the first composer writes the draft of the session.
    const next = store.openMemoryDraft("workspace", "planner");
    expect(store.hydrate(next, "task-1").attachments).toEqual([]);
    store.set(chat, "task-1", buildDraft("Edited"));
    expect(store.hydrate(identity, "task-1")).toEqual(buildDraft("Edited"));
  });

  test("a composer of a moved draft without text takes the text of the session", () => {
    const store = createStore({ storage: createMemoryClientStorage() });
    const chat = store.openMemoryDraft("workspace", "planner");
    store.set(identity, "task", buildDraft("Newer"));
    const changed = mock(() => {});
    store.subscribeChanged(chat, changed);
    store.move(chat, identity);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(store.hydrate(chat, "task")).toEqual(buildDraft("Newer"));
  });

  test("a moved draft goes after the text that the session has", () => {
    const store = createStore({ storage: createMemoryClientStorage() });
    const start = { workspaceId: "workspace", workspaceSessionId: "start" };
    store.set(identity, "task", buildDraft("First message"));
    store.set(start, null, buildDraft("And then"));
    store.move(start, identity);
    expect(store.hydrate(identity, "task").segments).toMatchObject([
      { text: "First message\n\nAnd then" },
    ]);
  });

  test("a moved draft keeps a file that came back from device storage", async () => {
    const options = { storage: createMemoryClientStorage(), deviceFiles: testFiles() };
    const start = { workspaceId: "workspace", workspaceSessionId: "start" };
    const session = { workspaceId: "workspace", workspaceSessionId: "session" };
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const before = createStore(options);
    before.set(start, null, pdfDraft(file));
    await before.saveAll();

    const store = createStore(options);
    store.hydrate(start, null);
    store.move(start, session);
    // The save of the moved draft runs later than the removal of the old files.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await store.saveAll();
    expect(await restoredFileText(createStore(options).hydrate(session, null))).toBe("pdf");
  });

  test("restores a file from device storage and releases its bytes on clear", async () => {
    const storage = createMemoryClientStorage();
    const deviceFiles = testFiles();
    const store = createStore({ storage, deviceFiles });
    const stagedFile = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    store.set(identity, "task-1", pdfDraft(stagedFile));
    await store.flush(identity);

    const draftKey = toAgentChatDraftStorageKey(identity);
    const raw = storage.getItem(draftKey);
    expect(raw).not.toContain("path");
    expect(raw).not.toContain("base64");
    const restored = createStore({ storage, deviceFiles });
    const draft = restored.hydrate(identity, "task-1");
    const id = draft.attachments?.[0]?.deviceFileId;
    if (!id) throw new Error("Missing device file ID.");
    const read = () => deviceFiles.store.read(deviceFileKey("solo", draftKey, id), stagedFile);
    expect(await read()).toMatchObject({ name: "brief.pdf", size: 3 });
    expect(await restoredFileText(draft)).toBe("pdf");

    restored.clear(identity);
    await restored.saveAll();
    await expect(read()).rejects.toThrow("missing");
  });

  test("reuses device bytes for the same file after later text edits", async () => {
    const storage = createMemoryClientStorage();
    const stagedFile = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const deviceFiles = testFiles();
    const write = spyOn(deviceFiles.store, "write");
    const store = createStore({ storage, deviceFiles });

    store.set(identity, "task-1", pdfDraft(stagedFile));
    await store.flush(identity);
    store.set(identity, "task-1", pdfDraft(stagedFile, "edited text"));
    await store.flush(identity);
    expect(write).toHaveBeenCalledTimes(1);

    const previous = createStore({ storage, deviceFiles }).hydrate(identity, "task-1");
    expect(previous.segments).toMatchObject([{ text: "edited text" }]);
    const replacement = new File(["new"], "brief.pdf", { type: "application/pdf" });
    store.set(identity, "task-1", pdfDraft(replacement, "replaced file"));
    await store.saveAll();

    const reopened = createStore({ storage, deviceFiles }).hydrate(identity, "task-1");
    expect(reopened.segments).toEqual([{ id: "text-1", kind: "text", text: "replaced file" }]);
    expect(await restoredFileText(reopened)).toBe("new");
    await expect(restoredFileText(previous)).rejects.toThrow("missing");
  });

  test("opening another chat releases the bytes of an expired draft", async () => {
    const storage = createMemoryClientStorage();
    const deviceFiles = testFiles();
    const options = { storage, deviceFiles, now: () => new Date("2026-07-01T09:59:59.000Z") };
    const previous = createStore(options);
    previous.set(
      identity,
      "task-1",
      pdfDraft(new File(["pdf"], "brief.pdf", { type: "application/pdf" })),
    );
    await previous.saveAll();
    const unopened = createStore(options).hydrate(identity, "task-1");

    const next = createStore({
      storage,
      deviceFiles,
      now: () => new Date("2026-07-08T10:00:00.000Z"),
    });
    next.hydrate({ ...identity, externalSessionId: "session-b" }, "task-2");
    await next.saveAll();

    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toBeNull();
    await expect(restoredFileText(unopened)).rejects.toThrow("missing");
  });

  test("preserves stale storage and reports file storage failures without dropping memory", async () => {
    const errors: Error[] = [];
    const storage = createMemoryClientStorage();
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const deviceFiles = testFiles();
    deviceFiles.store.write = async () => {
      throw new Error("disk full");
    };
    const store = createStore({
      storage,
      deviceFiles,
      reportPersistenceError: (error) => {
        errors.push(error);
      },
    });
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: buildDraft("old"),
      updatedAt: "2026-07-08T10:00:00.000Z",
    });

    store.set(identity, "task-1", pdfDraft(file));

    await store.flush(identity);

    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toContain("old");
    expect(errors[0]?.message).toContain('"brief.pdf"');
    expect(errors[0]?.message).toContain("disk full");
    expect(store.hydrate(identity, "task-1").attachments?.[0]?.file).toBe(file);
  });

  test("abandons a file write when the draft entry is replaced", async () => {
    const storage = createMemoryClientStorage();
    const started = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    const deviceFiles = testFiles();
    const write = deviceFiles.store.write;
    deviceFiles.store.write = async (key, file) => {
      started.resolve(key);
      await finish.promise;
      await write(key, file);
    };
    const store = createStore({ storage, deviceFiles });
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    store.set(identity, "task-1", pdfDraft(file));
    const staleFlush = store.flush(identity);
    const key = await started.promise;

    store.clear(identity);
    store.set(identity, "task-1", buildDraft("replacement"));
    finish.resolve();
    await staleFlush;
    await store.saveAll();

    const reopened = createStore({ storage, deviceFiles }).hydrate(identity, "task-1");
    expect(reopened).toEqual(buildDraft("replacement"));
    await expect(deviceFiles.store.read(key, { name: file.name })).rejects.toThrow("missing");
  });

  test("reports failed writes and restores the unsaved draft after a successful retry", async () => {
    const storage = createMemoryClientStorage();
    const write = storage.setItem;
    storage.setItem = () => {
      throw new Error("quota exceeded");
    };
    const errors: string[] = [];
    const store = createStore({
      storage,
      reportPersistenceError: (error) => errors.push(error.message),
    });
    const draft = buildDraft("keep me");
    store.set(identity, "task-1", draft);
    await store.flush(identity);
    expect(errors).toEqual([
      expect.stringContaining("Failed to persist message draft storage key"),
    ]);
    await expect(store.saveAll()).rejects.toThrow("Could not save a message draft.");
    expect(store.hydrate(identity, "task-1")).toEqual(draft);

    storage.setItem = write;
    await store.saveAll();
    expect(createStore({ storage }).hydrate(identity, "task-1")).toEqual(draft);
  });

  test("shortening an oversized edit preserves an unopened file from the saved draft", async () => {
    const storage = createMemoryClientStorage();
    const deviceFiles = testFiles();
    const file = new File(["pdf"], "open-me.pdf", { type: "application/pdf" });
    const first = createStore({ storage, deviceFiles });
    first.set(identity, "task-1", pdfDraft(file, "First"));
    await first.saveAll();
    const report = mock(() => {});
    const next = createStore({ storage, deviceFiles, reportPersistenceError: report });
    const restored = next.hydrate(identity, "task-1");
    next.set(identity, "task-1", {
      ...restored,
      segments: buildDraft("x".repeat(AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES)).segments,
    });
    await next.flush(identity);
    expect(report).toHaveBeenCalledWith(expect.any(ChatDraftTooLargeError));
    await expect(next.saveAll()).rejects.toThrow("This message draft is too long");
    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toBeNull();
    next.set(identity, "task-1", { ...restored, segments: buildDraft("Shorter").segments });
    await next.saveAll();
    const last = createStore({ storage, deviceFiles }).hydrate(identity, "task-1");
    expect(await restoredFileText(last)).toBe("pdf");
  });

  test("keeps memory when throwing storage cleanup fails", () => {
    const storage = createMemoryClientStorage();
    storage.removeItem = () => {
      throw new Error("remove failed");
    };
    const store = createStore({ storage });
    store.set(identity, "task-1", buildDraft("keep me"));

    expect(() => store.clear(identity, { throwOnStorageError: true })).toThrow(
      "Failed to remove message draft storage key",
    );

    expect(store.hydrate(identity, "task-1").segments[0]).toEqual(
      expect.objectContaining({ text: "keep me" }),
    );
  });

  test("clears storage only when the submitted draft version is still current", () => {
    const storage = createMemoryClientStorage();
    const store = createStore({ storage });
    const submittedVersion = store.set(identity, "task-1", buildDraft("submitted"));
    store.set(identity, "task-1", buildDraft("new draft"));

    const didClear = store.clear(identity, { onlyIfVersion: submittedVersion });

    expect(didClear).toBe(false);
    expect(store.hydrate(identity, "task-1").segments[0]).toEqual(
      expect.objectContaining({ text: "new draft" }),
    );
  });
});

test("a saved chat keeps staged bytes on the device when its runner changes", async () => {
  const options = { storage: createMemoryClientStorage(), deviceFiles: testFiles() };
  const chat = {
    workspaceId: "workspace",
    workspaceSessionId: "chat",
    sourceRunnerId: TEST_RUNNER_ID,
  };
  const readStaged = mock(
    async () => new File(["content"], "doc.pdf", { type: "application/pdf" }),
  );
  const store = createStore({ ...options, readStaged });
  store.set(chat, null, {
    ...buildDraft("text"),
    attachments: [{ id: "1", name: "doc.pdf", kind: "pdf", path: "/source/staged/doc.pdf" }],
  });
  await store.saveAll();
  expect(readStaged).toHaveBeenCalledWith(
    { runnerId: TEST_RUNNER_ID, path: "/source/staged/doc.pdf" },
    expect.anything(),
  );
  const moved = createStore(options).hydrate(
    { ...chat, sourceRunnerId: crypto.randomUUID() },
    null,
  );
  expect(moved.attachments?.[0]?.path).toBeUndefined();
  expect(await restoredFileText(moved)).toBe("content");
});

test("a legacy chat path with no runner cannot be used on a new owner", async () => {
  const storage = createMemoryClientStorage();
  const chat = { workspaceId: "workspace", workspaceSessionId: "chat" };
  const original = createStore({ storage });
  original.set(chat, null, {
    ...buildDraft("text"),
    attachments: [{ id: "1", name: "doc.pdf", kind: "pdf", path: "/source/staged/doc.pdf" }],
  });
  await original.saveAll();
  const readStaged = mock(async () => new File(["wrong"], "doc.pdf"));
  const moved = createStore({ storage, readStaged }).hydrate(
    { ...chat, sourceRunnerId: crypto.randomUUID() },
    null,
  );
  expect(moved.attachments?.[0]?.path).toBeUndefined();
  await expect(restoredFileText(moved)).rejects.toThrow("original runner");
  expect(readStaged).not.toHaveBeenCalled();
});

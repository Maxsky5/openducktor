import { memoryDeviceFiles } from "../platform/device-file";
import type { DraftDeviceFiles } from "./draft-files";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { UPSTREAM_TARGET_BRANCH, type WorkspaceSessionRefInput } from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage, type ClientStorage } from "../platform/client-storage";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { draftToSerializedText } from "./agent-chat-composer-message-parts";
import { createModelMentionSegment } from "./agent-chat-composer-draft";
import { createAgentChatDraftStore } from "./agent-chat-draft-store";
import {
  createNewWorkspaceSessionDraftStore,
  DRAFT_TOOL_ITEM_KINDS,
  NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY,
  toNewWorkspaceSessionDraftStorageKey,
  workspaceSessionDraftTitle,
} from "./new-workspace-session-draft-store";

const draftWithText = (text: string) => ({
  segments: [{ id: "t1", kind: "text" as const, text }],
  attachments: [],
});

const createStores = (options?: { storage?: ClientStorage; deviceFiles?: DraftDeviceFiles }) => {
  const storage = options?.storage ?? createMemoryClientStorage();
  const chatDrafts = createAgentChatDraftStore({
    storage,
    ...(options?.deviceFiles && { deviceFiles: options.deviceFiles }),
    scheduleTask: () => () => {},
  });
  const store = createNewWorkspaceSessionDraftStore({ storage, chatDrafts });
  return { storage, chatDrafts, store };
};

describe("NewWorkspaceSessionDraftStore", () => {
  test("keeps restored bytes across a workspace round trip and a runner change", async () => {
    const store = memoryDeviceFiles();
    const stored = new Set<string>();
    const deviceFiles: DraftDeviceFiles = {
      serverId: async () => "solo",
      store: {
        async write(name, file) {
          stored.add(name);
          await store.write(name, file);
        },
        async read(name, metadata) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          return store.read(name, metadata);
        },
        async remove(name) {
          stored.delete(name);
          await store.remove(name);
        },
      },
    };
    const file = new File(["data"], "sun.png", { type: "image/png" });
    const first = createStores({ deviceFiles });
    const { storage } = first;
    const { id } = first.store.createDraft("ws1");
    first.store.updateComposer(id, {
      ...draftWithText("See here"),
      attachments: [{ id: "file", kind: "image", name: file.name, file }],
    });
    await first.chatDrafts.saveAll();
    const originalFiles = new Set(stored);
    const next = createStores({ storage, deviceFiles });
    next.store.switchWorkspace(id, "ws2");
    await next.chatDrafts.saveAll();
    expect(stored.size).toBe(1);
    expect(stored).not.toEqual(originalFiles);
    next.store.switchWorkspace(id, "ws1");
    await next.chatDrafts.saveAll();
    expect(stored.size).toBe(1);
    const workspaceFiles = new Set(stored);
    next.store.updateOptions(id, {
      targetBranch: { branch: "old" },
      selectedModel: { runtimeKind: "codex", providerId: "acme", modelId: "old" },
    });
    expect(next.store.isModelValidationPending(id)).toBe(false);
    next.store.switchRunner(id, TEST_RUNNER_ID);
    expect(next.store.isModelValidationPending(id)).toBe(true);
    next.store.updateOptions(id, {
      selectedModel: { runtimeKind: "codex", providerId: "acme", modelId: "old", speed: "fast" },
    });
    expect(next.store.isModelValidationPending(id)).toBe(true);
    next.store.updateOptions(id, {
      selectedModel: { runtimeKind: "codex", providerId: "acme", modelId: "old" },
    });
    next.store.confirmModelValidation(id);
    expect(next.store.isModelValidationPending(id)).toBe(false);
    await next.chatDrafts.saveAll();
    const last = createStores({ storage, deviceFiles });
    const restored = last.store.getDraft(id)!;
    expect(restored.options).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      selectedModel: { runtimeKind: "codex", providerId: "acme", modelId: "old" },
      targetBranch: null,
    });
    expect(workspaceSessionDraftTitle(restored)).toBe("See here");
    const image = await restored.composer.attachments?.[0]?.source?.read();
    if (!(image instanceof File)) throw new Error("Missing image in the restored draft.");
    expect(await image.text()).toBe("data");
    expect(stored).toEqual(workspaceFiles);
    last.store.discard(id);
    await last.chatDrafts.saveAll();
    expect(stored.size).toBe(0);
  });

  test("titles a submitted message as the host titles its session", () => {
    const composer = {
      ...draftWithText("Look at this\n\nand fix it"),
      attachments: [{ id: "a", name: "sun.png", kind: "image" as const }],
    };
    expect(workspaceSessionDraftTitle({ composer })).toBe("Look at this");
    expect(workspaceSessionDraftTitle({ composer }, composer)).toBe(
      "Look at this and fix it sun.png",
    );
    const long = draftWithText("word ".repeat(40));
    expect(workspaceSessionDraftTitle({ composer: long }, long)).toBe(`${"word ".repeat(23)}word…`);
  });

  test("keeps focus on open untouched draft and creates new independent drafts otherwise", () => {
    const { store } = createStores();
    const first = store.ensureDraftForNewSession("ws-1", null);
    expect(first.lifecycle).toBe("untouched");
    expect(store.ensureDraftForNewSession("ws-1", first.id).id).toBe(first.id);

    store.updateComposer(first.id, draftWithText("Hello world"));
    expect(store.getDraft(first.id)?.lifecycle).toBe("retained");

    const second = store.ensureDraftForNewSession("ws-1", first.id);
    expect(second.id).not.toBe(first.id);
    expect(second.lifecycle).toBe("untouched");
    expect(store.getSnapshot()).toHaveLength(2);
  });

  test("auto-discards untouched drafts on view leave and restores retained drafts via AgentChatDraftStore", async () => {
    const { storage, chatDrafts, store: store1 } = createStores();

    const blank = store1.createDraft("ws-1");
    const releaseBlank = store1.attachDraftView(blank.id);
    releaseBlank();
    await Promise.resolve();
    expect(store1.getDraft(blank.id)).toBeNull();

    const edited = store1.createDraft("ws-1");
    store1.updateComposer(edited.id, draftWithText("  First line title  \nSecond line"));
    store1.updateOptions(edited.id, { location: "local_worktree" });
    await chatDrafts.saveAll();

    expect(workspaceSessionDraftTitle(store1.getDraft(edited.id)!)).toBe("First line title");
    expect(storage.getItem(toNewWorkspaceSessionDraftStorageKey("ws-1", edited.id))).not.toBeNull();

    const { store: store2 } = createStores({ storage });
    const restored = store2.getDraft(edited.id);
    expect(restored).not.toBeNull();
    expect(restored?.lifecycle).toBe("retained");
    expect(restored?.options.location).toBe("local_worktree");
    expect(workspaceSessionDraftTitle(restored!)).toBe("First line title");
  });

  test("draft titles and submitted previews show the model label without changing the saved target", () => {
    const target = {
      runtimeKind: "claude" as const,
      runtimeProfileId: "team",
      providerId: "acme",
      modelId: "opus",
    };
    const composer = { segments: [createModelMentionSegment(target)] };
    expect(workspaceSessionDraftTitle({ composer })).toBe("@opus:team");
    expect(draftToSerializedText(composer)).toBe("@opus:team");
    expect(composer.segments[0]?.target).toEqual(target);
  });
  test("names a /goal draft by its objective", () => {
    const { store } = createStores();
    const draft = store.createDraft("ws-1");
    store.updateComposer(draft.id, draftWithText("/goal Ship the feature"));
    expect(workspaceSessionDraftTitle(store.getDraft(draft.id)!)).toBe("Ship the feature");
    store.updateComposer(draft.id, draftWithText("/goal\nShip the feature"));
    expect(workspaceSessionDraftTitle(store.getDraft(draft.id)!)).toBe("Ship the feature");
    store.updateComposer(draft.id, draftWithText("/goal"));
    expect(workspaceSessionDraftTitle(store.getDraft(draft.id)!)).toBe("/goal");
  });

  test("clears Tracked upstream when leaving Current checkout", () => {
    const { store } = createStores();
    const draft = store.createDraft("ws-1");
    store.updateOptions(draft.id, { targetBranch: { branch: UPSTREAM_TARGET_BRANCH } });
    expect(store.getDraft(draft.id)?.options.targetBranch).toEqual({
      branch: UPSTREAM_TARGET_BRANCH,
    });
    store.updateOptions(draft.id, { location: "local_worktree" });
    expect(store.getDraft(draft.id)?.options.targetBranch).toBeNull();
  });

  test("remembers last used work location in storage and defaults to current checkout", () => {
    const { storage, store: store1 } = createStores();
    const first = store1.createDraft("ws-1");
    expect(first.options.location).toBe("local_repo_root");
    expect(first.lifecycle).toBe("untouched");

    store1.updateOptions(first.id, { location: "local_worktree" });
    expect(storage.getItem(NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY)).toBe("local_worktree");
    expect(store1.getDraft(first.id)?.lifecycle).toBe("retained");

    const { store: store2 } = createStores({ storage });
    const second = store2.createDraft("ws-1");
    expect(second.options.location).toBe("local_worktree");
    expect(second.lifecycle).toBe("untouched");

    const third = store2.createDraft("ws-1");
    store2.updateOptions(third.id, { location: "existing_worktree" });
    expect(storage.getItem(NEW_WORKSPACE_SESSION_LAST_LOCATION_STORAGE_KEY)).toBe(
      "existing_worktree",
    );
    expect(store2.getDraft(third.id)?.lifecycle).toBe("retained");
  });

  test("switchWorkspace keeps text, attachments, location, and role while stripping workspace references", async () => {
    const { storage, chatDrafts, store } = createStores();
    const draft = store.createDraft("ws-1");
    store.updateOptions(draft.id, {
      location: "local_worktree",
      worktree: { mode: "from_name", name: "old-wt", branchName: "feat/old" },
      customAgentRoleId: "role-1",
      targetBranch: { remote: "origin", branch: "main" },
      selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    });
    store.updateComposer(draft.id, {
      segments: [
        { id: "t1", kind: "text", text: "Check " },
        {
          id: "f1",
          kind: "file_reference",
          file: { id: "f1", path: "src/a.ts", name: "a.ts", kind: "code" },
        },
        {
          id: "s1",
          kind: "skill_mention",
          skill: {
            id: "s1",
            name: "skill",
            path: "/repo/.agents/skills/skill",
            description: "desc",
          },
        },
        {
          id: "m1",
          kind: "session_mention",
          session: { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "chat-1" },
          label: "Old chat",
        },
      ],
      attachments: [{ id: "att-1", path: "/staged/a.png", name: "a.png", kind: "image" }],
    });
    await chatDrafts.saveAll();

    const persistence = store.composerPersistence(draft.id);
    let changeCount = 0;
    const unsubscribe = persistence.subscribeExternalChange?.(() => {
      changeCount += 1;
    });
    try {
      const { removedReferenceCount } = store.switchWorkspace(draft.id, "ws-2");
      expect(removedReferenceCount).toBe(3);
      expect(changeCount).toBe(1);
      const moved = store.getDraft(draft.id)!;
      expect(moved.workspaceId).toBe("ws-2");
      expect(moved.options.customAgentRoleId).toBe("role-1");
      expect(moved.options.location).toBe("local_worktree");
      expect(moved.options.worktree).toEqual({ mode: "from_name", name: "", branchName: null });
      expect(moved.options.existingWorktreeDirectory).toBeNull();
      expect(moved.options.targetBranch).toBeNull();
      expect(moved.options.selectedModel).toBeNull();
      expect(moved.composer.attachments).toHaveLength(1);
      expect(persistence.hydrate().segments).toEqual([{ id: "t1", kind: "text", text: "Check " }]);
      expect(storage.getItem(toNewWorkspaceSessionDraftStorageKey("ws-1", draft.id))).toBeNull();
    } finally {
      unsubscribe?.();
    }
  });

  test("derives starting state from StartupAttemptStore, blocks discard while pending, and retires on save", async () => {
    const connection = createTestClientConnection();
    const store = connection.drafts.newWorkspaceSessions;
    const draft = store.createDraft("ws-1");
    const persistence = store.composerPersistence(draft.id);
    persistence.set(draftWithText("Ship it"));
    await persistence.flush();

    expect(persistence.clear()).toBe(false);
    expect(store.getDraft(draft.id)).not.toBeNull();

    const attemptId = connection.startupAttempts.begin({
      origin: {
        workspaceId: "ws-1",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "workspace", draftId: draft.id },
      },
      label: "Ship it",
      presentation: "inline",
      submittedComposer: draftWithText("Ship it"),
    });
    expect(store.isStarting(draft.id)).toBe(true);
    expect(store.discard(draft.id)).toBe(false);

    // A failed start gives the text back only while its version stays, so a new item keeps it.
    const sentVersion = persistence.readVersion();
    store.setToolItems(draft.id, "terminal", new Set(["terminal-1"]));
    expect(persistence.readVersion()).toBe(sentVersion);

    connection.startupAttempts.fail(attemptId, "Failed to create worktree");
    expect(store.isStarting(draft.id)).toBe(false);
    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");

    connection.startupAttempts.setSaved(attemptId, {
      state: "saved",
      target: {
        kind: "workspace",
        record: {
          id: "saved-1",
          runtimeKind: "codex",
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "native-1",
          executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
          roleSnapshot: null,
          selectedModel: null,
          generatedTitle: "Ship it",
          manualTitle: null,
          targetBranch: null,
          createdAt: 1000,
          updatedAt: 1000,
          archivedAt: null,
        },
      },
    });
    expect(store.getDraft(draft.id)).toBeNull();
    expect(
      connection.storage.getItem(toNewWorkspaceSessionDraftStorageKey("ws-1", draft.id)),
    ).toBeNull();
  });

  test("adds an external excerpt to the current text and tells the composer", () => {
    const { store } = createStores();
    const draft = store.createDraft("ws-1");
    const persistence = store.composerPersistence(draft.id);
    let changes = 0;
    persistence.subscribeExternalChange?.(() => {
      changes += 1;
    });
    persistence.set(draftWithText("Explain this:"));
    const append = (text: string) =>
      persistence.updateExternal?.((current) =>
        draftWithText(`${draftToSerializedText(current)} ${text}`),
      );
    expect(append("npm ERR!")).toBe(true);
    expect(draftToSerializedText(persistence.hydrate())).toBe("Explain this: npm ERR!");
    expect(changes).toBe(1);
    expect(persistence.updateExternal?.((current) => current)).toBe(false);
  });

  describe("a reload between the save of the session and its first message", () => {
    const startSavedSession = () => {
      const connection = createTestClientConnection({ scheduleTask: () => () => {} });
      const store = connection.drafts.newWorkspaceSessions;
      const draft = store.createDraft("ws-1");
      const persistence = store.composerPersistence(draft.id);
      persistence.set(draftWithText("Ship it"));
      const attemptId = connection.startupAttempts.begin({
        origin: {
          workspaceId: "ws-1",
          runnerId: TEST_RUNNER_ID,
          scope: { kind: "workspace", draftId: draft.id },
        },
        label: "Ship it",
        presentation: "inline",
      });
      const save = () =>
        connection.startupAttempts.setSaved(attemptId, {
          state: "saved",
          target: {
            kind: "workspace",
            record: {
              id: draft.id,
              runtimeKind: "codex",
              runnerId: TEST_RUNNER_ID,
              externalSessionId: null,
              executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
              roleSnapshot: null,
              selectedModel: null,
              generatedTitle: null,
              manualTitle: null,
              targetBranch: null,
              createdAt: 1000,
              updatedAt: 1000,
              archivedAt: null,
            },
          },
        });
      const textAfterReload = async () => {
        await connection.dispose();
        const { store: reopened } = createStores({ storage: connection.storage });
        const saved = reopened.getDraft(draft.id);
        return saved && draftToSerializedText(saved.composer);
      };
      return { connection, store, draft, attemptId, persistence, save, textAfterReload };
    };

    test("finds the text while the outcome of the message is unknown", async () => {
      const start = startSavedSession();
      await start.persistence.flush();
      start.save();
      expect(start.store.getSnapshot()).toEqual([]);
      expect(await start.textAfterReload()).toBe("Ship it");
    });

    test("finds no draft after the session got the message", async () => {
      const start = startSavedSession();
      await start.persistence.flush();
      start.save();
      start.connection.startupAttempts.setInstruction(start.attemptId, { state: "accepted" });
      expect(await start.textAfterReload()).toBeNull();
    });
  });

  test("prunes drafts for removed workspaces while keeping closed-workspace drafts", async () => {
    const { storage, chatDrafts, store } = createStores();
    const open = store.createDraft("ws-open");
    const closed = store.createDraft("ws-closed");
    const removed = store.createDraft("ws-removed");
    store.updateComposer(open.id, draftWithText("Open"));
    store.updateComposer(closed.id, draftWithText("Closed"));
    store.updateComposer(removed.id, draftWithText("Removed"));
    await chatDrafts.saveAll();

    store.pruneRemovedWorkspaces(new Set(["ws-open", "ws-closed"]));
    expect(store.getDraft(open.id)).not.toBeNull();
    expect(store.getDraft(closed.id)).not.toBeNull();
    expect(store.getDraft(removed.id)).toBeNull();
    expect(
      storage.getItem(toNewWorkspaceSessionDraftStorageKey("ws-removed", removed.id)),
    ).toBeNull();
  });

  test("attachDraftView tolerates StrictMode remounts and workspace switches", async () => {
    const { store } = createStores();
    const draft = store.createDraft("ws-1");

    const releaseFirst = store.attachDraftView(draft.id);
    releaseFirst();
    const releaseSecond = store.attachDraftView(draft.id);
    await Promise.resolve();
    expect(store.getDraft(draft.id)).not.toBeNull();

    // Switching workspace suppresses leave from the previous workspace's view lease.
    store.switchWorkspace(draft.id, "ws-2");
    releaseSecond();
    await Promise.resolve();
    expect(store.getDraft(draft.id)?.workspaceId).toBe("ws-2");

    // Normal leave in the current workspace discards an untouched draft.
    const releaseThird = store.attachDraftView(draft.id);
    releaseThird();
    await Promise.resolve();
    expect(store.getDraft(draft.id)).toBeNull();
  });
});

describe("NewWorkspaceSessionDraftStore with session panels", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const NONE: ReadonlySet<string> = new Set();
  const TERMINAL = new Set(["terminal-1"]);

  const openStores = (options?: {
    storage?: ClientStorage;
    releaseExpired?: () => Promise<void>;
    clock?: { time: number };
  }) => {
    const storage = options?.storage ?? createMemoryClientStorage();
    const clock = options?.clock ?? { time: Date.now() };
    const chatDrafts = createAgentChatDraftStore({
      storage,
      scheduleTask: () => () => {},
    });
    const released: WorkspaceSessionRefInput[] = [];
    const refreshed: WorkspaceSessionRefInput[] = [];
    const forgotten: WorkspaceSessionRefInput[] = [];
    const store = createNewWorkspaceSessionDraftStore({
      storage,
      chatDrafts,
      now: () => new Date(clock.time),
      tools: {
        releaseExpired: async (owner) => {
          released.push(owner);
          await options?.releaseExpired?.();
          return true;
        },
        forget: (owner) => forgotten.push(owner),
        refreshComments: (owner) => refreshed.push(owner),
      },
    });
    return { storage, clock, chatDrafts, store, released, refreshed, forgotten };
  };
  const reportAll = (
    store: ReturnType<typeof openStores>["store"],
    draftId: string,
    terminals: ReadonlySet<string> = NONE,
  ) => {
    for (const kind of DRAFT_TOOL_ITEM_KINDS)
      store.setToolItems(draftId, kind, kind === "terminal" ? terminals : NONE);
  };
  const isSaved = (storage: ClientStorage, draftId: string) =>
    storage.getItem(toNewWorkspaceSessionDraftStorageKey("ws-1", draftId)) !== null;

  test("keeps a draft with a terminal and no text after its view closes", async () => {
    const { storage, store } = openStores();
    const draft = store.createDraft("ws-1");
    const closeView = store.attachDraftView(draft.id);
    store.setToolItems(draft.id, "terminal", TERMINAL);
    closeView();
    await Promise.resolve();

    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");
    expect(store.isEdited(draft.id)).toBe(false);
    expect(isSaved(storage, draft.id)).toBe(true);
    // A new session opens beside the draft with the terminal.
    expect(store.ensureDraftForNewSession("ws-1", draft.id).id).not.toBe(draft.id);
  });

  test("removes an unedited draft that lost its last item once no view shows it", async () => {
    const { storage, store, forgotten } = openStores();
    const draft = store.createDraft("ws-1");
    const closeView = store.attachDraftView(draft.id);
    store.setToolItems(draft.id, "terminal", TERMINAL);
    store.setToolItems(draft.id, "terminal", NONE);
    await Promise.resolve();
    expect(store.getDraft(draft.id)?.lifecycle).toBe("untouched");
    expect(isSaved(storage, draft.id)).toBe(false);

    expect(forgotten).toEqual([]);
    closeView();
    await Promise.resolve();
    expect(store.getDraft(draft.id)).toBeNull();
    expect(forgotten).toEqual([{ workspaceId: "ws-1", sessionId: draft.id }]);
  });

  test("forgets the saved panels and comments of the drafts of a removed workspace", () => {
    const { store, forgotten } = openStores();
    const removed = store.createDraft("ws-1");
    const kept = store.createDraft("ws-2");
    for (const { id } of [removed, kept]) store.updateComposer(id, draftWithText("Ship it"));
    store.pruneRemovedWorkspaces(new Set(["ws-2"]));
    expect(forgotten).toEqual([{ workspaceId: "ws-1", sessionId: removed.id }]);
  });

  test("keeps the text of a draft that lost its last item", () => {
    const { store } = openStores();
    const draft = store.createDraft("ws-1");
    store.updateComposer(draft.id, draftWithText("Ship it"));
    store.setToolItems(draft.id, "terminal", TERMINAL);
    store.setToolItems(draft.id, "terminal", NONE);
    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");
    expect(store.isEdited(draft.id)).toBe(true);
  });

  test("keeps a loaded draft without text until each kind reported its items", async () => {
    const first = openStores();
    const draft = first.store.createDraft("ws-1");
    first.store.setToolItems(draft.id, "terminal", TERMINAL);

    const { store, storage } = openStores({ storage: first.storage });
    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");
    for (const kind of DRAFT_TOOL_ITEM_KINDS.slice(1)) store.setToolItems(draft.id, kind, NONE);
    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");

    // The host lost the terminal of the last run.
    store.setToolItems(draft.id, "terminal", NONE);
    await Promise.resolve();
    expect(store.getDraft(draft.id)).toBeNull();
    expect(isSaved(storage, draft.id)).toBe(false);
  });

  test("restarts the expiry for a new item, and not for the items of the last run", () => {
    const first = openStores();
    const start = first.clock.time;
    const draft = first.store.createDraft("ws-1");
    first.clock.time += DAY_MS;
    first.store.setToolItems(draft.id, "terminal", TERMINAL);
    expect(first.store.getDraft(draft.id)?.updatedAt).toBe(start + DAY_MS);

    const clock = { time: start + 2 * DAY_MS };
    const { store, refreshed } = openStores({ storage: first.storage, clock });
    reportAll(store, draft.id, TERMINAL);
    expect(store.getDraft(draft.id)?.updatedAt).toBe(start + DAY_MS);
    expect(refreshed).toEqual([]);

    store.setToolItems(draft.id, "browser", new Set(["page-1"]));
    expect(store.getDraft(draft.id)?.updatedAt).toBe(start + 2 * DAY_MS);
    expect(refreshed).toEqual([{ workspaceId: "ws-1", sessionId: draft.id }]);
  });

  test("closes the tools of an expired draft before it forgets the draft", async () => {
    const first = openStores();
    const draft = first.store.createDraft("ws-1");
    first.store.setToolItems(draft.id, "terminal", TERMINAL);

    const release = Promise.withResolvers<void>();
    const { store, storage, released } = openStores({
      storage: first.storage,
      clock: { time: first.clock.time + 365 * DAY_MS },
      releaseExpired: () => release.promise,
    });
    expect(store.getSnapshot()).toEqual([]);
    expect(released).toEqual([{ workspaceId: "ws-1", sessionId: draft.id }]);
    expect(isSaved(storage, draft.id)).toBe(true);
    expect(store.hasDraft("ws-1", draft.id)).toBe(true);

    release.resolve();
    await Bun.sleep(0);
    expect(isSaved(storage, draft.id)).toBe(false);
    expect(store.hasDraft("ws-1", draft.id)).toBe(false);
  });

  test("lists an expired draft again when its tools cannot close", async () => {
    const first = openStores();
    const draft = first.store.createDraft("ws-1");
    first.store.setToolItems(draft.id, "terminal", TERMINAL);

    const { store } = openStores({
      storage: first.storage,
      clock: { time: first.clock.time + 365 * DAY_MS },
      releaseExpired: async () => {
        throw new Error("The host did not close the terminal.");
      },
    });
    expect(store.getSnapshot()).toEqual([]);
    await Bun.sleep(0);
    expect(store.getSnapshot().map(({ id }) => id)).toEqual([draft.id]);
  });

  test("leaves the items in the first workspace on a workspace switch", () => {
    const { store } = openStores();
    const draft = store.createDraft("ws-1");
    store.updateComposer(draft.id, draftWithText("Ship it"));
    store.setToolItems(draft.id, "terminal", TERMINAL);
    store.switchWorkspace(draft.id, "ws-2");
    expect(store.draftsWithHostTools()).toEqual([]);
    expect(store.getDraft(draft.id)?.lifecycle).toBe("retained");
    store.updateComposer(draft.id, draftWithText(""));
    expect(store.getDraft(draft.id)?.lifecycle).toBe("untouched");
  });

  test("removes a draft whose session exists, and only in the workspace of the session", () => {
    const { storage, store, forgotten } = openStores();
    const started = store.createDraft("ws-1");
    const other = store.createDraft("ws-1");
    for (const { id } of [started, other]) store.updateComposer(id, draftWithText("Ship it"));

    store.retireStarted({ workspaceId: "ws-2", sessionId: started.id })();
    expect(store.getSnapshot()).toHaveLength(2);
    const removeSaved = store.retireStarted({ workspaceId: "ws-1", sessionId: started.id });
    expect(store.getSnapshot().map(({ id }) => id)).toEqual([other.id]);
    expect(isSaved(storage, started.id)).toBe(true);
    removeSaved();
    expect(isSaved(storage, started.id)).toBe(false);
    // The session keeps the panels and the comments.
    expect(forgotten).toEqual([]);
  });
});

import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  type ClientStorage,
  createMemoryClientStorage,
} from "@openducktor/frontend-core/platform/client-storage";
import { withMockedToast } from "@/test-utils/mock-toast";
import { terminalTab } from "./session-panels-test-harness";
import { nativeRow } from "./session-child-rows";
import { sessionPanelContext, browserTabIdFixture } from "@/test-utils/session-panel-fixtures";
import {
  canMovePanelTab,
  fileEntryId,
  openChildPanelTab,
  reconcileSessionPanelLayout,
  selectedPanelTabId,
  shownPanelTabs,
  sideChatEntry,
  type SessionPanelLayout,
  type SessionPanelOwner,
  sessionPanelOwnerKey,
} from "./session-panel-layout";
import {
  createSessionPanelLayoutStore,
  type SessionPanelLayoutStore,
  sessionPanelLayoutStorageKey,
} from "./session-panel-layout-store";

const taskOwner = (taskId = "task-1"): SessionPanelOwner => ({
  kind: "task",
  workspaceId: `workspace-${globalThis.crypto.randomUUID()}`,
  taskId,
});

let storage: ClientStorage;
let store: SessionPanelLayoutStore;

beforeEach(() => {
  storage = createMemoryClientStorage();
  store = createSessionPanelLayoutStore(storage);
});

const TAB_1 = browserTabIdFixture(1);
const TAB_2 = browserTabIdFixture(2);

const savedRecord = (owner: SessionPanelOwner) =>
  JSON.parse(storage.getItem(sessionPanelLayoutStorageKey(owner)) ?? "null");

/** A layout with each kind of entry, and selections of saved and unsaved tabs. */
const layoutWithBrowserTabs = (layout: SessionPanelLayout): SessionPanelLayout => ({
  ...layout,
  panels: {
    right: [
      { id: "terminal:tab:1", kind: "terminal", tabId: "tab:1", terminalId: "1" },
      { id: "diffs", kind: "diffs" },
      {
        id: `browser:${TAB_1}`,
        kind: "browser",
        tabId: TAB_1,
      },
    ],
    bottom: [
      {
        id: `browser:${TAB_2}`,
        kind: "browser",
        tabId: TAB_2,
      },
      { id: "new_tab:bottom", kind: "new_tab" },
    ],
  },
  closedKinds: ["document", "files"],
  selectedRight: { build: "terminal:tab:1", spec: `browser:${TAB_1}`, qa: null },
  selectedBottom: `browser:${TAB_2}`,
});

const BROWSER_TABS_RECORD = {
  version: 2,
  panels: {
    right: [{ kind: "diffs" }, { kind: "browser", tabId: TAB_1 }],
    bottom: [{ kind: "browser", tabId: TAB_2 }],
  },
  closedKinds: ["document", "files"],
  selectedRight: { spec: `browser:${TAB_1}`, build: null, qa: null },
  selectedBottom: `browser:${TAB_2}`,
};

describe("session panel layout store", () => {
  test("does not save the tool call tab, and saves its selection as none", () => {
    const owner = taskOwner();

    store.update(owner, (layout) => ({
      ...layout,
      panels: {
        right: [
          { id: "diffs", kind: "diffs" },
          { id: "tool_call", kind: "tool_call" },
        ],
        bottom: [],
      },
      selectedRight: { build: "tool_call" },
    }));

    expect(savedRecord(owner)).toMatchObject({
      panels: { right: [{ kind: "diffs" }], bottom: [] },
      selectedRight: { build: null },
    });
  });

  test("restores a saved layout once and keeps it in memory", () => {
    const owner = taskOwner();
    storage.setItem(
      sessionPanelLayoutStorageKey(owner),
      JSON.stringify({
        version: 2,
        panels: { right: [{ kind: "files" }, { kind: "diffs" }], bottom: [] },
        closedKinds: ["document"],
        selectedRight: { build: "files" },
        selectedBottom: null,
      }),
    );

    const layout = store.read(owner);

    expect(layout.panels.right.map((entry) => entry.id)).toEqual(["files", "diffs"]);
    expect(layout.closedKinds).toEqual(["document"]);
    expect(layout.selectedRight).toEqual({ build: "files" });
    storage.removeItem(sessionPanelLayoutStorageKey(owner));
    expect(store.read(owner)).toBe(layout);
    expect(store.takeReadError(owner)).toBeNull();
  });

  test("saves and restores the selection of a custom workflow role", () => {
    const owner = taskOwner();

    store.update(owner, (layout) => ({
      ...layout,
      panels: { right: [{ id: "diffs", kind: "diffs" }], bottom: [] },
      selectedRight: { alpha_writer: "diffs" },
    }));

    expect(savedRecord(owner)).toMatchObject({ selectedRight: { alpha_writer: "diffs" } });
    const restoredOwner = taskOwner("task-2");
    storage.setItem(
      sessionPanelLayoutStorageKey(restoredOwner),
      JSON.stringify(savedRecord(owner)),
    );
    expect(store.read(restoredOwner).selectedRight).toEqual({ alpha_writer: "diffs" });
  });

  test("saves browser tabs with their selections, and restores them", () => {
    const owner = taskOwner();

    store.update(owner, layoutWithBrowserTabs);

    expect(savedRecord(owner)).toEqual(BROWSER_TABS_RECORD);
    const restoredOwner = taskOwner();
    storage.setItem(
      sessionPanelLayoutStorageKey(restoredOwner),
      JSON.stringify(BROWSER_TABS_RECORD),
    );
    const restored = store.read(restoredOwner);
    const saved = store.read(owner);
    expect(restored.panels.right).toEqual(saved.panels.right.slice(1));
    expect(restored.panels.bottom).toEqual(saved.panels.bottom.slice(0, 1));
    expect(restored.selectedRight).toEqual({ spec: `browser:${TAB_1}`, build: null, qa: null });
    expect(restored.selectedBottom).toBe(`browser:${TAB_2}`);
  });

  test("saves the open state of each panel in the layout record, and restores it", () => {
    const owner = taskOwner();

    store.setBottomState(owner, "open");
    store.update(owner, (layout) => ({
      ...layout,
      panels: { ...layout.panels, right: [{ id: "diffs", kind: "diffs" }] },
    }));
    store.setRightOpen(owner, false);

    expect(savedRecord(owner)).toEqual({
      version: 2,
      panels: { right: [{ kind: "diffs" }], bottom: [] },
      closedKinds: [],
      selectedRight: {},
      selectedBottom: null,
      open: { right: false, bottom: true },
    });
    const restored = createSessionPanelLayoutStore(storage);
    expect(restored.readPanels(owner)).toEqual({ right: false, bottom: "restoring" });
    expect(restored.read(owner).panels.right).toEqual([{ id: "diffs", kind: "diffs" }]);
    expect(restored.readPanels(taskOwner())).toEqual({ right: null, bottom: "default" });
  });

  test.each([
    ["default", undefined, "default"],
    ["closed", false, "closed"],
    ["open", true, "restoring"],
    ["restoring", true, "restoring"],
    ["open_while_closing", true, "restoring"],
  ] as const)(
    "saves the bottom state %s as %p, and restores it as %s",
    (state, saved, restored) => {
      const owner = taskOwner();
      store.setRightOpen(owner, true);
      store.setBottomState(owner, state);

      expect(savedRecord(owner).open.bottom).toBe(saved);
      expect(createSessionPanelLayoutStore(storage).readPanels(owner).bottom).toBe(restored);
    },
  );

  test("tells no view when the shown view writes its check", () => {
    const owner = taskOwner();
    let changes = 0;
    const unsubscribe = store.subscribe(() => {
      changes += 1;
    });
    try {
      store.writeBottomCheck(owner, { tabCount: 2, wasOpen: true });
    } finally {
      unsubscribe();
    }

    expect(changes).toBe(0);
    expect(store.readBottomCheck(owner)).toEqual({ tabCount: 2, wasOpen: true });
  });

  test("reports each restore failure cause once for the connection", () => {
    const owners = [taskOwner(), taskOwner()];
    for (const owner of owners) storage.setItem(sessionPanelLayoutStorageKey(owner), "{}");
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(store.readPanels(owners[0]!)).toEqual({ right: null, bottom: "default" });
      expect(store.takeReadError(owners[0]!)).not.toBeNull();
      expect(store.takeReadError(owners[1]!)).toBeNull();
      expect(consoleError).toHaveBeenCalledWith(
        "[session-panels] Failed to read the saved panel layout.",
        expect.objectContaining({ owner: owners[0] }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  test("upgrades a v1 layout once with its tool tabs, closed kinds, and selections", () => {
    const owner = taskOwner();
    const v1Key = sessionPanelLayoutStorageKey(owner).replace(":v2:", ":v1:");
    storage.setItem(
      v1Key,
      JSON.stringify({
        version: 1,
        panels: { right: ["files", "diffs"], bottom: ["document"] },
        closedKinds: ["ci_checks"],
        selectedRight: { build: "diffs", spec: null },
      }),
    );

    const layout = store.read(owner);

    expect(layout).toEqual({
      panels: {
        right: [
          { id: "files", kind: "files" },
          { id: "diffs", kind: "diffs" },
        ],
        bottom: [{ id: "document", kind: "document" }],
      },
      closedKinds: ["ci_checks"],
      selectedRight: { build: "diffs", spec: null },
      selectedBottom: null,
    });
    expect(storage.getItem(v1Key)).toBeNull();
    expect(savedRecord(owner)).toEqual({
      version: 2,
      panels: {
        right: [{ kind: "files" }, { kind: "diffs" }],
        bottom: [{ kind: "document" }],
      },
      closedKinds: ["ci_checks"],
      selectedRight: { build: "diffs", spec: null },
      selectedBottom: null,
    });
    expect(store.takeReadError(owner)).toBeNull();
  });

  test("removes the v1 layouts of removed owners that no read upgraded", () => {
    const kept = taskOwner("kept");
    const removed: SessionPanelOwner = {
      kind: "task",
      workspaceId: kept.workspaceId,
      taskId: "removed",
    };
    const v1Key = (owner: SessionPanelOwner) =>
      sessionPanelLayoutStorageKey(owner).replace(":v2:", ":v1:");
    for (const owner of [kept, removed]) storage.setItem(v1Key(owner), "{}");

    store.prune({ kind: "tasks", workspaceId: kept.workspaceId, ids: new Set(["kept"]) });

    expect(storage.getItem(v1Key(kept))).toBe("{}");
    expect(storage.getItem(v1Key(removed))).toBeNull();
  });

  test("saves tool tab changes and keeps live terminal changes in memory only", () => {
    const owner = taskOwner();
    const key = sessionPanelLayoutStorageKey(owner);

    store.update(owner, (layout) => ({
      ...layout,
      panels: { ...layout.panels, right: [{ id: "diffs", kind: "diffs" }] },
    }));
    expect(savedRecord(owner)).toEqual({
      version: 2,
      panels: { right: [{ kind: "diffs" }], bottom: [] },
      closedKinds: [],
      selectedRight: {},
      selectedBottom: null,
    });

    storage.setItem(key, "unchanged marker");
    store.update(owner, (layout) => ({
      ...layout,
      panels: {
        ...layout.panels,
        bottom: [{ id: "terminal:tab:1", kind: "terminal", tabId: "tab:1", terminalId: "1" }],
      },
    }));

    expect(storage.getItem(key)).toBe("unchanged marker");
    expect(
      store
        .snapshot()
        .get(sessionPanelOwnerKey(owner))
        ?.panels.bottom.map((entry) => entry.id),
    ).toEqual(["terminal:tab:1"]);
  });

  test("reports each save failure cause once and reports it again after recovery", async () => {
    const owner = taskOwner();
    let failure: string | null = "The storage quota is full.";
    const layoutStore = createSessionPanelLayoutStore({
      ...storage,
      setItem: (key, value) => {
        if (failure !== null) throw new Error(failure);
        storage.setItem(key, value);
      },
    });
    const selectTool = (kind: "diffs" | "files" | "document") =>
      layoutStore.update(owner, (layout) => ({
        ...layout,
        panels: { ...layout.panels, right: [{ id: kind, kind }] },
      }));
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      await withMockedToast(async ({ toastErrorMock }) => {
        selectTool("diffs");
        failure = "Site data is blocked.";
        layoutStore.setRightOpen(owner, false);
        failure = "The storage quota is full.";
        selectTool("files");

        expect(layoutStore.read(owner).panels.right).toEqual([{ id: "files", kind: "files" }]);
        expect(layoutStore.readPanels(owner).right).toBe(false);
        expect(toastErrorMock).toHaveBeenCalledTimes(2);

        failure = null;
        selectTool("document");
        expect(savedRecord(owner)).toMatchObject({
          panels: { right: [{ kind: "document" }] },
          open: { right: false },
        });
        failure = "The storage quota is full.";
        selectTool("files");

        expect(consoleError).toHaveBeenCalledTimes(3);
        expect(toastErrorMock).toHaveBeenCalledTimes(3);
      });
    } finally {
      consoleError.mockRestore();
    }
  });

  test("removes the layouts of tasks, chats, and workspaces that no longer exist", () => {
    const kept = taskOwner("kept");
    const workspaceId = kept.workspaceId;
    const removedTask: SessionPanelOwner = { kind: "task", workspaceId, taskId: "removed" };
    const keptChat: SessionPanelOwner = { kind: "chat", workspaceId, sessionId: "kept-chat" };
    const removedChat: SessionPanelOwner = { kind: "chat", workspaceId, sessionId: "gone" };
    const keptDraft: SessionPanelOwner = { kind: "chat", workspaceId, sessionId: "kept-draft" };
    const otherWorkspace = taskOwner("task-1");
    const owners = [kept, removedTask, keptChat, removedChat, keptDraft, otherWorkspace];
    for (const owner of owners) {
      store.update(owner, (layout) => ({
        ...layout,
        panels: { ...layout.panels, right: [{ id: "files", kind: "files" }] },
      }));
    }

    store.prune({ kind: "workspaces", ids: new Set([workspaceId]) });
    store.prune({ kind: "tasks", workspaceId, ids: new Set(["kept"]) });
    store.prune({
      kind: "chats",
      workspaceId,
      ids: new Set(["kept-chat"]),
      isDraft: (id) => id === "kept-draft",
    });

    const stored = (owner: SessionPanelOwner) =>
      storage.getItem(sessionPanelLayoutStorageKey(owner)) !== null;
    expect(owners.map(stored)).toEqual([true, false, true, false, true, false]);
    const snapshot = store.snapshot();
    expect(owners.map((owner) => snapshot.has(sessionPanelOwnerKey(owner)))).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
    ]);
  });

  test("a draft keeps the place and the selection of its terminals, and a session does not", () => {
    const draft: SessionPanelOwner = { kind: "chat", workspaceId: "ws-1", sessionId: "draft-1" };
    let isDraft = true;
    const placeTerminal = () => {
      const saving = createSessionPanelLayoutStore(storage, () => isDraft);
      saving.update(draft, (layout) => ({
        ...layout,
        panels: {
          right: [
            { id: "files", kind: "files" },
            { id: "terminal:new-tab", kind: "terminal", tabId: "new-tab", terminalId: "t1" },
            { id: "diffs", kind: "diffs" },
          ],
          bottom: [],
        },
        selectedRight: { chat: "terminal:new-tab" },
      }));
      saving.setRightOpen(draft, true);
      return createSessionPanelLayoutStore(storage, () => isDraft).read(draft);
    };
    // After a reload, the host list names the terminal by its ID and gives its tab another ID.
    const reconciled = (layout: SessionPanelLayout, terminalIds: string[]) =>
      reconcileSessionPanelLayout(
        layout,
        sessionPanelContext({
          ownerKind: "chat",
          selectionKey: "chat",
          terminal: { tabs: terminalIds.map((id) => terminalTab(id)) },
        }),
      );

    const restored = placeTerminal();
    expect(restored.panels.right.map(({ kind }) => kind)).toEqual(["files", "terminal", "diffs"]);
    const live = reconciled(restored, ["t1"]);
    expect(live.panels.right.map(({ kind }) => kind)).toEqual(["files", "terminal", "diffs"]);
    expect(live.panels.bottom).toEqual([]);
    expect(live.selectedRight.chat).toBe(live.panels.right[1]?.id);
    // After a host restart, the terminal is gone.
    expect(reconciled(restored, []).panels.right.map(({ kind }) => kind)).toEqual([
      "files",
      "diffs",
    ]);

    isDraft = false;
    expect(placeTerminal().panels.right.map(({ kind }) => kind)).toEqual(["files", "diffs"]);
  });

  test("moves the tool tabs and the open state of a draft to its next workspace", () => {
    const from: SessionPanelOwner = { kind: "chat", workspaceId: "ws-1", sessionId: "draft-1" };
    const to: SessionPanelOwner = { kind: "chat", workspaceId: "ws-2", sessionId: "draft-1" };
    store.update(from, (layout) => ({
      ...layout,
      panels: {
        right: [
          { id: "files", kind: "files" },
          { id: `browser:${TAB_1}`, kind: "browser", tabId: TAB_1 },
        ],
        bottom: [{ id: "terminal:tab:1", kind: "terminal", tabId: "tab:1", terminalId: "1" }],
      },
    }));
    store.setRightOpen(from, true);
    store.setBottomState(from, "open");
    const removed: (readonly SessionPanelOwner[])[] = [];
    store.subscribePrunes((owners) => removed.push(owners));

    store.moveToolTabs(from, to, { isBottomOpen: true });

    expect(store.read(to).panels).toEqual({
      right: [{ id: "files", kind: "files" }],
      bottom: [],
    });
    expect(store.readPanels(to)).toMatchObject({ right: true, bottom: "open" });
    expect(savedRecord(to)).not.toBeNull();
    expect(savedRecord(from)).toBeNull();
    // The open files of the first workspace close with their owner.
    expect(removed).toEqual([[from]]);
  });

  test("removes the records of removed owners, and tells listeners each removed owner once", () => {
    const kept = taskOwner("kept");
    const workspaceId = kept.workspaceId;
    const savedTask: SessionPanelOwner = { kind: "task", workspaceId, taskId: "saved" };
    const oldTask: SessionPanelOwner = { kind: "task", workspaceId, taskId: "old" };
    const memoryChat: SessionPanelOwner = { kind: "chat", workspaceId, sessionId: "chat-1" };
    store.update(savedTask, (layout) => ({
      ...layout,
      panels: { ...layout.panels, right: [{ id: "files", kind: "files" }] },
    }));
    storage.setItem(sessionPanelLayoutStorageKey(oldTask), "{}");
    store.read(memoryChat);
    const prunes: (readonly SessionPanelOwner[])[] = [];
    const unsubscribe = store.subscribePrunes((owners) => prunes.push(owners));

    try {
      store.prune({ kind: "tasks", workspaceId, ids: new Set(["kept"]) });
      store.prune({ kind: "tasks", workspaceId, ids: new Set(["kept"]) });
      store.prune({ kind: "chats", workspaceId, ids: new Set(), isDraft: () => false });
    } finally {
      unsubscribe();
    }
    store.prune({ kind: "tasks", workspaceId, ids: new Set() });

    expect(storage.getItem(sessionPanelLayoutStorageKey(savedTask))).toBeNull();
    expect(storage.getItem(sessionPanelLayoutStorageKey(oldTask))).toBeNull();

    expect(prunes).toHaveLength(2);
    expect(prunes[0]).toHaveLength(2);
    expect(prunes[0]).toEqual(expect.arrayContaining([savedTask, oldTask]));
    expect(prunes[1]).toEqual([memoryChat]);
  });

  test("reports a continuing cleanup failure once and reports it again after recovery", async () => {
    const owner = taskOwner();
    store.update(owner, layoutWithBrowserTabs);
    const key = sessionPanelLayoutStorageKey(owner);
    let blocked = true;
    const blockedStore = createSessionPanelLayoutStore({
      ...storage,
      get length(): number {
        if (blocked) throw new Error("Site data is blocked.");
        return storage.length;
      },
    });
    const prune = () => blockedStore.prune({ kind: "workspaces", ids: new Set() });
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      await withMockedToast(async ({ toastErrorMock }) => {
        prune();
        prune();
        expect(storage.getItem(key)).not.toBeNull();
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(toastErrorMock).toHaveBeenCalledTimes(1);

        blocked = false;
        prune();
        expect(storage.getItem(key)).toBeNull();
        blocked = true;
        prune();

        expect(consoleError).toHaveBeenCalledTimes(2);
        expect(toastErrorMock).toHaveBeenCalledTimes(2);
      });
    } finally {
      consoleError.mockRestore();
    }
  });

  test("removes with a task list only the task layouts of its own workspace", () => {
    const task = taskOwner();
    const chat: SessionPanelOwner = {
      kind: "chat",
      workspaceId: task.workspaceId,
      sessionId: "chat-1",
    };
    const otherTask = taskOwner();
    for (const owner of [task, chat, otherTask]) {
      store.update(owner, (layout) => ({
        ...layout,
        panels: { ...layout.panels, right: [{ id: "files", kind: "files" }] },
      }));
    }

    store.prune({ kind: "tasks", workspaceId: task.workspaceId, ids: new Set() });

    const stored = (owner: SessionPanelOwner) =>
      storage.getItem(sessionPanelLayoutStorageKey(owner)) !== null;
    expect([task, chat, otherTask].map(stored)).toEqual([false, true, true]);
  });

  test("saves tool tabs only, and a selected terminal as a selection whose tab is gone", () => {
    const owner = taskOwner();

    store.update(owner, (layout) => ({
      ...layout,
      panels: {
        right: [
          { id: "terminal:tab:1", kind: "terminal", tabId: "tab:1", terminalId: "1" },
          { id: "diffs", kind: "diffs" },
          { id: "files", kind: "files" },
        ],
        bottom: [{ id: "new_tab:bottom", kind: "new_tab" }],
      },
      closedKinds: ["document"],
      selectedRight: { build: "terminal:tab:1", spec: "files" },
      selectedBottom: "new_tab:bottom",
    }));

    expect(savedRecord(owner)).toEqual({
      version: 2,
      panels: { right: [{ kind: "diffs" }, { kind: "files" }], bottom: [] },
      closedKinds: ["document"],
      selectedRight: { spec: "files", build: null },
      selectedBottom: null,
    });
  });
});

describe("file tabs", () => {
  test("saves the file, panel, order, and selection of file tabs, and restores previews as normal tabs", () => {
    const owner = taskOwner();
    const repoFile = { rootPath: "/repo", relativePath: "src/a.ts" };
    const localFile = { rootPath: "/tmp", relativePath: "notes.md", access: "local" as const };
    store.update(owner, (layout) => ({
      ...layout,
      panels: {
        right: [
          { id: "diffs", kind: "diffs" },
          { id: fileEntryId(repoFile), kind: "file", file: repoFile, isPreview: true },
        ],
        bottom: [{ id: fileEntryId(localFile), kind: "file", file: localFile, isPreview: false }],
      },
      selectedRight: { build: fileEntryId(repoFile) },
      selectedBottom: fileEntryId(localFile),
    }));

    expect(savedRecord(owner).panels).toEqual({
      right: [{ kind: "diffs" }, { kind: "file", file: repoFile }],
      bottom: [{ kind: "file", file: localFile }],
    });

    const restored = createSessionPanelLayoutStore(storage).read(owner);
    expect(restored.panels.right[1]).toEqual({
      id: fileEntryId(repoFile),
      kind: "file",
      file: repoFile,
      isPreview: false,
    });
    expect(restored.panels.bottom[0]).toEqual({
      id: fileEntryId(localFile),
      kind: "file",
      file: localFile,
      isPreview: false,
    });
    expect(restored.selectedRight).toEqual({ build: fileEntryId(repoFile) });
    expect(restored.selectedBottom).toBe(fileEntryId(localFile));
  });
});

test("keeps a side chat ID, scopes native tabs to a parent, and reuses an open tab", () => {
  const owner = taskOwner();
  const children = {
    parentKey: "a",
    inventory: null,
    rows: [],
    startBlockedReason: null,
  };
  const context = sessionPanelContext({ children });
  const side = sideChatEntry("side");
  const native = (id: string, status: "running" | "completed" = "running") => ({
    kind: "subagent" as const,
    id,
    parentKey: "a",
    row: nativeRow(
      {
        kind: "subagent",
        partId: id,
        correlationKey: id,
        status,
        description: id,
        agent: "review",
        externalSessionId: id,
      },
      {
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "parent",
      },
    ),
  });
  for (const entry of [side, native("one"), native("two"), native("one", "completed")]) {
    store.update(owner, (current) => openChildPanelTab(current, "task", "build", entry));
  }
  const layout = store.read(owner);
  expect(selectedPanelTabId(layout, "right", context)).toBe("one");
  expect(
    shownPanelTabs(layout, "right", context)
      .filter((tab) => tab.kind === "subagent")
      .map((tab) => [tab.id, tab.row.state]),
  ).toEqual([
    ["one", "done"],
    ["two", "running"],
  ]);
  const other = sessionPanelContext({ children: { ...children, parentKey: "b" } });
  expect(shownPanelTabs(layout, "right", other).some((tab) => tab.kind === "subagent")).toBe(false);
  // A side chat whose row is not known yet stays where it is. A native subagent tab can move.
  expect(canMovePanelTab(layout, context, side.id, "bottom")).toBe(false);
  expect(canMovePanelTab(layout, context, "one", "bottom")).toBe(true);
  expect(savedRecord(owner).panels.right).toContainEqual({ kind: "side_chat", id: "side" });
  expect(JSON.stringify(savedRecord(owner))).not.toContain("subagent");
  const restored = createSessionPanelLayoutStore(storage).read(owner);
  expect(reconcileSessionPanelLayout(restored, context).panels.right).toContainEqual(side);
  const removed = sessionPanelContext({ children: { ...children, inventory: new Set() } });
  expect(reconcileSessionPanelLayout(restored, removed).panels.right).not.toContainEqual(side);
});

test("saves the Subagents tab in its panel and restores it there", () => {
  const owner = taskOwner();
  store.update(owner, (current) => ({
    ...current,
    panels: {
      right: [{ id: "diffs", kind: "diffs" }],
      bottom: [{ id: "subagents", kind: "subagents" }],
    },
    selectedBottom: "subagents",
  }));
  expect(savedRecord(owner).panels.bottom).toEqual([{ kind: "subagents" }]);
  const restored = createSessionPanelLayoutStore(storage).read(owner);
  expect(restored.panels.bottom).toEqual([{ id: "subagents", kind: "subagents" }]);
  expect(restored.selectedBottom).toBe("subagents");
});

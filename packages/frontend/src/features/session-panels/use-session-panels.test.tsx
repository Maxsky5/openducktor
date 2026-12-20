import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type BrowserTabSummary, type RepoAction } from "@openducktor/contracts";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, useMemo } from "react";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { BrowserRuntimeProvider } from "@/features/browser/browser-runtime";
import { useBrowserPanelModel } from "@/features/browser/use-browser-panel-model";
import { inAppLinkTarget } from "@/lib/link-open";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { withMockedToast } from "@/test-utils/mock-toast";
import { editFileTab, startFileTabSave } from "@/test-utils/file-tab-edits";
import { useFileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import { createTerminalSessionsFixture } from "@/test-utils/session-panel-fixtures";
import {
  appendRightPanelEntry,
  browserTabEntry,
  findPanelTab,
  type SessionPanelOwner,
  sessionPanelOwnerKey,
} from "./session-panel-layout";
import { sessionPanelLayoutStorageKey } from "./session-panel-layout-store";
import { useSessionPanels } from "./use-session-panels";

import {
  DEFAULT_RIGHT_IDS,
  entryIdOf,
  expectPanelSlidesOut,
  hostTab,
  layoutStore,
  newTaskOwner,
  NO_TERMINAL_TABS,
  renderBrowserPanels,
  renderPanels,
  savedBrowserEntry,
  saveLayout,
  saveOpen,
  type SelectionProps,
  startTestConnection,
  TAB_1,
  TAB_2,
  terminalTab,
  testConnection,
  WITHOUT_CI_CHECKS,
  wrapper,
} from "./session-panels-test-harness";

beforeEach(startTestConnection);

describe("useSessionPanels", () => {
  test("offers no right panel toggle and no bottom panel without a task or chat", () => {
    const view = renderPanels(null, {});

    expect(view.result.current.rightToggle).toBeNull();
    expect(view.result.current.bottomToggle.isAvailable).toBe(false);
    expect(view.result.current.right.isVisible).toBe(false);
    expect(view.result.current.right.tabs).toEqual([]);
  });

  test("lists the kinds that each panel can open now and why a terminal cannot start", () => {
    const view = renderPanels(newTaskOwner(), {
      startBlockedReason: "Terminals are loading.",
    });

    // The open unique tabs have no entry.
    expect(view.result.current.right.launcher).toEqual([
      { kind: "terminal", disabledReason: "Terminals are loading." },
    ]);
    act(() => view.result.current.right.onClose("diffs"));
    expect(view.result.current.right.launcher).toEqual([
      { kind: "diffs", disabledReason: null },
      { kind: "terminal", disabledReason: "Terminals are loading." },
    ]);
    expect(view.result.current.bottom.launcher).toEqual([
      { kind: "terminal", disabledReason: "Terminals are loading." },
    ]);
  });

  test("offers discovery Retry on the terminal card while discovery fails", () => {
    const onRetryDiscovery = () => {};
    const view = renderPanels(newTaskOwner(), {
      startBlockedReason: "Terminal discovery failed. Retry terminal discovery.",
      discoveryError: "Offline.",
      onRetryDiscovery,
    });

    expect(view.result.current.bottom.launcher).toEqual([
      {
        kind: "terminal",
        disabledReason: "Terminal discovery failed. Retry terminal discovery.",
        recovery: { label: "Retry terminal discovery", disabled: false, onRun: onRetryDiscovery },
      },
    ]);
  });

  test("keeps the panel models of an owner when the layout of another owner changes", () => {
    const owner = newTaskOwner();
    const tab = terminalTab("terminal-1");
    const view = renderPanels(owner, {
      tabs: [tab],
      mountedTabs: [{ scopeKey: sessionPanelOwnerKey(owner), runnerId: TEST_RUNNER_ID, tab }],
    });
    const { right, bottom } = view.result.current;
    const store = layoutStore();
    const other = newTaskOwner();

    act(() =>
      store.update(other, (layout) => ({
        ...layout,
        closedKinds: [...layout.closedKinds, "files"],
      })),
    );

    expect(view.result.current.right).toBe(right);
    expect(view.result.current.bottom).toBe(bottom);
  });

  test("reveals and reuses the bottom New tab chooser without starting a tool", () => {
    const view = renderPanels(newTaskOwner(), {});
    act(() => view.result.current.bottom.onAddTab());
    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.result.current.bottom.selectedTabId).toBe("new_tab:bottom");
    expect(view.result.current.bottom.contentFocus.read()?.entryId).toBe("new_tab:bottom");
    act(() => view.result.current.bottom.onAddTab());
    expect(view.result.current.bottom.tabs.filter((tab) => tab.kind === "new_tab")).toHaveLength(1);
    expect(view.starts).toEqual([]);
    view.unmount();
  });

  test("starts a terminal in place of the right panel New tab and focuses it", () => {
    const view = renderPanels(newTaskOwner(), {});

    act(() => view.result.current.right.onAddTab());
    expect(view.result.current.right.selectedTabId).toBe("new_tab:right");

    act(() => view.result.current.right.onPick("terminal"));

    expect(view.starts).toEqual([undefined]);
    expect(view.result.current.right.tabs.map((tab) => tab.kind)).toEqual([
      "document",
      "diffs",
      "files",
      "terminal",
    ]);
    expect(view.result.current.right.selectedTabId).toBe("terminal:creating:1");
    expect(view.result.current.right.focusRequest).toBe(1);
    expect(view.result.current.right.activeTerminalKey).toContain("creating:1");
  });

  test("moves a terminal to the right panel and hides the emptied bottom panel", () => {
    const owner = newTaskOwner();
    const tab = terminalTab("terminal-1");
    const view = renderPanels(owner, {
      tabs: [tab],
      mountedTabs: [{ scopeKey: sessionPanelOwnerKey(owner), runnerId: TEST_RUNNER_ID, tab }],
    });
    expect(view.result.current.bottom.isVisible).toBe(true);
    const entryId = entryIdOf(view.result.current.bottom.tabs, "terminal");
    expect(view.result.current.bottom.terminalMounts.map((mount) => mount.tab.tabId)).toEqual([
      "tab:terminal-1",
    ]);

    expect(view.result.current.canMove(entryId, "right")).toBe(true);
    expect(view.result.current.canMove("diffs", "bottom")).toBe(false);
    act(() => view.result.current.onMove(entryId, "right"));

    expectPanelSlidesOut(view, "bottom");
    expect(view.result.current.bottom.tabs).toEqual([]);
    expect(view.result.current.right.selectedTabId).toBe(entryId);
    expect(view.result.current.right.focusRequest).toBe(1);
    expect(view.result.current.right.terminalMounts.map((mount) => mount.tab.tabId)).toEqual([
      "tab:terminal-1",
    ]);
    expect(view.result.current.bottom.terminalMounts).toEqual([]);
  });

  test("keeps the right panel terminals of another owner mounted but hidden", () => {
    const first = newTaskOwner();
    const second: SessionPanelOwner = {
      kind: "task",
      workspaceId: first.workspaceId,
      taskId: "task-2",
    };
    const tab = terminalTab("terminal-1");
    const mountedTabs = [{ scopeKey: sessionPanelOwnerKey(first), runnerId: TEST_RUNNER_ID, tab }];
    const terminalsFor = (owner: SessionPanelOwner) =>
      createTerminalSessionsFixture({
        scopeKey: sessionPanelOwnerKey(owner),
        tabs: owner === first ? [tab] : [],
        mountedTabs,
      });
    const view = renderHook(
      ({ owner }: { owner: SessionPanelOwner }) =>
        useSessionPanels({
          owner,
          selectionKey: "build",
          unavailableKinds: WITHOUT_CI_CHECKS,
          terminals: terminalsFor(owner),
        }),
      { initialProps: { owner: first }, wrapper },
    );
    const entryId = entryIdOf(view.result.current.bottom.tabs, "terminal");
    act(() => view.result.current.onMove(entryId, "right"));

    view.rerender({ owner: second });

    expect(view.result.current.right.tabs.map((entry) => entry.kind)).toEqual([
      "document",
      "diffs",
      "files",
    ]);
    expect(view.result.current.right.terminalMounts).toEqual([
      expect.objectContaining({
        key: `${sessionPanelOwnerKey(first)}:tab:terminal-1`,
        value: null,
      }),
    ]);
    expect(view.result.current.right.activeTerminalKey).toBeNull();
    expect(view.result.current.bottom.terminalMounts).toEqual([]);
  });

  test("offers the move of a terminal in the render that first shows it", () => {
    const owner = newTaskOwner();
    const tab = terminalTab("terminal-1");
    const answers: boolean[] = [];
    const view = renderHook(
      ({ tabs }: { tabs: TerminalTab[] }) => {
        const panels = useSessionPanels({
          owner,
          selectionKey: "build",
          unavailableKinds: WITHOUT_CI_CHECKS,
          terminals: createTerminalSessionsFixture({ scopeKey: sessionPanelOwnerKey(owner), tabs }),
        });
        // The tab strip asks this while it renders the new tab.
        const shownTerminal = panels.bottom.tabs.find((entry) => entry.kind === "terminal");
        if (shownTerminal) answers.push(panels.canMove(shownTerminal.id, "right"));
      },
      { initialProps: { tabs: NO_TERMINAL_TABS }, wrapper },
    );

    view.rerender({ tabs: [tab] });

    expect(answers[0]).toBe(true);
  });

  test("selects the first tab when another role closes the remembered tab", () => {
    const owner = newTaskOwner();
    const terminals = createTerminalSessionsFixture({ scopeKey: sessionPanelOwnerKey(owner) });
    const builder: SelectionProps = { selectionKey: "build" };
    const view = renderHook(
      ({ selectionKey }: SelectionProps) =>
        useSessionPanels({ owner, selectionKey, unavailableKinds: WITHOUT_CI_CHECKS, terminals }),
      { initialProps: builder, wrapper },
    );
    act(() => view.result.current.right.onSelect("files"));

    view.rerender({ selectionKey: "spec" });
    act(() => view.result.current.right.onClose("files"));
    view.rerender({ selectionKey: "build" });

    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(["document", "diffs"]);
    expect(view.result.current.right.selectedTabId).toBe("document");
  });

  test("shows a hidden right panel when a terminal moves into it", () => {
    const owner = newTaskOwner();
    saveOpen(owner, "right", false);
    const tab = terminalTab("terminal-1");
    const view = renderPanels(owner, { tabs: [tab] });
    expect(view.result.current.right.isVisible).toBe(false);

    act(() =>
      view.result.current.onDrop(entryIdOf(view.result.current.bottom.tabs, "terminal"), "right", {
        id: "diffs",
        position: "after",
      }),
    );

    expect(view.result.current.right.isVisible).toBe(true);
    expect(view.result.current.right.tabs.map((entry) => entry.kind)).toEqual([
      "document",
      "diffs",
      "terminal",
      "files",
    ]);
  });

  test("keeps a host-started terminal in a closed bottom panel until the user opens it", () => {
    const view = renderPanels(newTaskOwner(), { tabs: [terminalTab("setup", "host")] });

    expect(view.result.current.bottom.tabs).toHaveLength(1);
    expect(view.result.current.bottom.isVisible).toBe(false);

    act(() => view.result.current.bottomToggle.onToggle());

    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.result.current.bottom.focusRequest).toBe(1);
  });

  test("runs a repository action at the end of the bottom panel and shows the panel", () => {
    const existing = terminalTab("terminal-1", "host");
    const view = renderPanels(newTaskOwner(), { tabs: [existing] });
    const action: RepoAction = {
      id: "test",
      icon: "test",
      name: "Run tests",
      command: "bun test",
      runOnWorktreeCreate: false,
      waitBeforeAgentStart: false,
    };

    act(() => view.result.current.runAction(action));

    expect(view.starts).toEqual([action]);
    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.result.current.bottom.tabs.map((tab) => tab.id)).toEqual([
      "terminal:tab:terminal-1",
      "terminal:creating:1",
    ]);
    expect(view.result.current.bottom.selectedTabId).toBe("terminal:creating:1");
  });

  test("starts one terminal when the user opens an empty bottom panel", () => {
    const view = renderPanels(newTaskOwner(), { isLoading: true, isSynced: false });

    act(() => {
      view.result.current.bottomToggle.onToggle();
    });
    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.starts).toEqual([]);

    view.setTerminals({});

    expect(view.starts).toEqual([undefined]);
    expect(view.result.current.bottom.selectedTabId).toBe("terminal:creating:1");
    view.setTerminals({ isLoading: true });
    view.setTerminals({});
    expect(view.starts).toHaveLength(1);
  });

  test("starts no terminal when the bottom panel already has a terminal after discovery", () => {
    const owner = newTaskOwner();
    const view = renderPanels(owner, { isLoading: true, isSynced: false });

    act(() => view.result.current.bottomToggle.onToggle());
    view.setTerminals({ tabs: [terminalTab("terminal-1", "host")] });

    expect(view.starts).toEqual([]);
    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.result.current.bottom.tabs).toHaveLength(1);
  });

  test("hides the bottom panel when the host list no longer has its last terminal", () => {
    const view = renderPanels(newTaskOwner(), { tabs: [terminalTab("terminal-1")] });
    act(() => view.result.current.bottomToggle.onToggle());
    act(() => view.result.current.bottomToggle.onToggle());
    expect(view.result.current.bottom.isVisible).toBe(true);

    view.setTerminals({ tabs: [] });

    expect(view.result.current.bottom.tabs).toEqual([]);
    expectPanelSlidesOut(view, "bottom");
  });

  test("keeps an empty bottom panel open while discovery is pending", () => {
    const view = renderPanels(newTaskOwner(), { isLoading: true, isSynced: false });

    act(() => view.result.current.bottomToggle.onToggle());
    view.setTerminals({ isLoading: true, isSynced: false });

    expect(view.result.current.bottom.tabs).toEqual([]);
    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.starts).toEqual([]);
  });

  test("does not start a terminal when the user hides the bottom panel before discovery ends", () => {
    const view = renderPanels(newTaskOwner(), { isLoading: true, isSynced: false });

    act(() => view.result.current.bottomToggle.onToggle());
    act(() => view.result.current.bottomToggle.onToggle());
    view.setTerminals({});

    expectPanelSlidesOut(view, "bottom");
    expect(view.starts).toEqual([]);
  });

  test("slides a panel that the user toggles, also back when the user reopens it during a close", () => {
    const view = renderPanels(newTaskOwner(), {});
    // The first render shows the panel at once.
    expect(view.result.current.right.presence).toBe("open");

    act(() => view.result.current.rightToggle?.onToggle());
    expect(view.result.current.rightToggle?.isOpen).toBe(false);
    expect(view.result.current.right.isVisible).toBe(true);
    expect(view.result.current.right.presence).toBe("closing");

    act(() => view.result.current.rightToggle?.onToggle());
    expect(view.result.current.right.presence).toBe("opening");
    act(() => view.result.current.right.onSettled());
    expect(view.result.current.right.presence).toBe("open");

    act(() => view.result.current.rightToggle?.onToggle());
    expectPanelSlidesOut(view, "right");
  });

  test("a view that becomes hidden drops its terminal focus requests", () => {
    const view = renderPanels(newTaskOwner(), { tabs: [terminalTab("terminal-1")] });
    const reopenBottom = () => {
      act(() => view.result.current.bottomToggle.onToggle());
      act(() => view.result.current.bottomToggle.onToggle());
    };
    try {
      reopenBottom();
      expect(view.result.current.bottom.focusRequest).toBe(1);

      act(() => view.setActive(false));
      act(() => view.setActive(true));
      expect(view.result.current.bottom.focusRequest).toBe(0);

      reopenBottom();
      expect(view.result.current.bottom.focusRequest).toBe(1);
    } finally {
      view.unmount();
    }
  });

  test("ignores the removed Control+backtick shortcut", () => {
    const view = renderPanels(newTaskOwner(), { tabs: [terminalTab("terminal-1")] });
    expect(view.result.current.bottom.isVisible).toBe(true);

    act(() => {
      fireEvent.keyDown(window, { key: "`", ctrlKey: true });
    });
    expect(view.result.current.bottom.presence).toBe("open");

    act(() => view.result.current.bottomToggle.onToggle());
    expectPanelSlidesOut(view, "bottom");
  });

  test("asks at once before it closes a terminal that runs a command, and changes nothing", () => {
    const closeCalls: boolean[] = [];
    const view = renderPanels(newTaskOwner(), {
      tabs: [terminalTab("terminal-1")],
      runningCommandTerminalIds: new Set(["terminal-1"]),
      onClose: async (_tab, confirmTerminate) => {
        closeCalls.push(confirmTerminate);
        return { closed: true };
      },
    });
    const entryId = entryIdOf(view.result.current.bottom.tabs, "terminal");

    act(() => view.result.current.bottom.onClose(entryId));

    expect(view.result.current.terminalClose.candidate?.terminalId).toBe("terminal-1");
    expect(closeCalls).toEqual([]);
    expect(view.result.current.bottom.tabs.map((tab) => tab.id)).toEqual([entryId]);
    expect(view.result.current.bottom.selectedTabId).toBe(entryId);
    expect(view.result.current.bottom.presence).toBe("open");
  });

  test("closes the other tabs at once when no tab asks, and selects the right-clicked tab", () => {
    const view = renderPanels(newTaskOwner(), {});
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(DEFAULT_RIGHT_IDS);

    act(() => view.result.current.right.onBulkClose("diffs", "to_right"));
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(["document", "diffs"]);

    act(() => view.result.current.right.onBulkClose("diffs", "others"));
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(["diffs"]);
    expect(view.result.current.right.selectedTabId).toBe("diffs");
    expect(view.result.current.bulkClose.candidate).toBeNull();
  });

  test("asks once before a bulk close stops a command, and Cancel keeps every tab", () => {
    const closeCalls: [string, boolean][] = [];
    const view = renderPanels(newTaskOwner(), {
      tabs: [terminalTab("terminal-1"), terminalTab("terminal-2")],
      runningCommandTerminalIds: new Set(["terminal-2"]),
      onClose: async (tab, confirmTerminate) => {
        closeCalls.push([tab.terminalId ?? "", confirmTerminate]);
        return { closed: true };
      },
    });
    const [first] = view.result.current.bottom.tabs.map((tab) => tab.id);
    if (!first) throw new Error("Expected a terminal tab.");

    act(() => view.result.current.bottom.onBulkClose(first, "all"));
    expect(view.result.current.bulkClose.candidate).toEqual({ files: 0, terminals: 1 });
    act(() => view.result.current.bulkClose.onCancel());
    expect(view.result.current.bulkClose.candidate).toBeNull();
    expect(closeCalls).toEqual([]);
    expect(view.result.current.bottom.tabs).toHaveLength(2);

    act(() => view.result.current.bottom.onBulkClose(first, "all"));
    act(() => view.result.current.bulkClose.onConfirm());
    // The batch question replaces the question of each terminal.
    expect(closeCalls).toEqual([
      ["terminal-1", true],
      ["terminal-2", true],
    ]);
    expect(view.result.current.terminalClose.candidate).toBeNull();
  });

  test("gives the drafts of a confirmed bulk close, and keeps a file that saves now", () => {
    const owner = newTaskOwner();
    const ownerKey = sessionPanelOwnerKey(owner);
    const view = renderPanels(owner, {});
    const edited = { rootPath: "/repo", relativePath: "edited.ts" };
    const saving = { rootPath: "/repo", relativePath: "saving.ts" };
    act(() => view.result.current.files.open(edited, { focus: false }));
    act(() =>
      view.result.current.right.onKeepFile(entryIdOf(view.result.current.right.tabs, "file")),
    );
    act(() => view.result.current.files.open(saving, { focus: false }));
    const registry = renderHook(() => useFileTabRegistry(), { wrapper }).result.current;
    act(() => {
      editFileTab(registry, ownerKey, edited);
      startFileTabSave(registry, ownerKey, saving);
    });

    act(() => view.result.current.right.onBulkClose("document", "others"));
    expect(view.result.current.bulkClose.candidate).toEqual({ files: 1, terminals: 0 });
    const discarded: string[] = [];
    act(() =>
      view.result.current.bulkClose.onConfirm((drafts) =>
        discarded.push(...drafts.map((draft) => draft.contents)),
      ),
    );

    expect(discarded).toEqual(["edited"]);
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual([
      "document",
      entryIdOf(view.result.current.right.tabs, "file"),
    ]);
    expect(view.result.current.right.selectedTabId).toBe("document");
  });

  test("hides a panel at once when the user collapses it with its separator", () => {
    const view = renderPanels(newTaskOwner(), { tabs: [terminalTab("terminal-1")] });
    expect(view.result.current.right.presence).toBe("open");
    expect(view.result.current.bottom.presence).toBe("open");

    act(() => view.result.current.right.onCollapsed());
    act(() => view.result.current.bottom.onCollapsed());

    expect(view.result.current.rightToggle?.isOpen).toBe(false);
    expect(view.result.current.right.presence).toBe("closed");
    expect(view.result.current.bottomToggle.isOpen).toBe(false);
    expect(view.result.current.bottom.presence).toBe("closed");

    // One click on the toggle opens the panel again.
    act(() => view.result.current.rightToggle?.onToggle());
    expect(view.result.current.right.presence).toBe("opening");
  });

  test("tells the user once when it cannot restore a saved layout", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      await withMockedToast(async ({ toastErrorMock }) => {
        const owner = newTaskOwner();
        testConnection().storage.setItem(
          sessionPanelLayoutStorageKey(owner),
          JSON.stringify({
            version: 2,
            panels: { right: [], bottom: [{ kind: "browser", tabId: "not-a-tab-id" }] },
            closedKinds: [],
            selectedRight: {},
            selectedBottom: null,
          }),
        );

        const view = renderPanels(owner, {});
        expect(view.result.current.right.tabs.map((tab) => tab.kind)).toEqual([
          "document",
          "diffs",
          "files",
        ]);
        expect(view.result.current.bottom.tabs).toEqual([]);

        view.unmount();
        renderPanels(owner, {});
        expect(toastErrorMock).toHaveBeenCalledTimes(1);
        expect(toastErrorMock).toHaveBeenCalledWith("Could not restore the saved panels", {
          description: expect.stringContaining("The default panels are shown."),
        });
        expect(consoleError).toHaveBeenCalledWith(
          "[session-panels] Failed to read the saved panel layout.",
          expect.objectContaining({ owner }),
        );
      });
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("useSessionPanels browser tabs", () => {
  test("offers a Browser card in both panels with its blocked reason", () => {
    const view = renderBrowserPanels(newTaskOwner(), {
      startBlockedReason: "Close a browser tab to open another one.",
    });

    const browserCard = {
      kind: "browser" as const,
      disabledReason: "Close a browser tab to open another one.",
    };
    expect(view.result.current.right.launcher).toEqual([
      { kind: "terminal", disabledReason: null },
      browserCard,
    ]);
    expect(view.result.current.bottom.launcher).toEqual([
      { kind: "terminal", disabledReason: null },
      browserCard,
    ]);
  });

  test("opens a picked browser tab, asks the browser feature to open it, and focuses its address bar", () => {
    const opened: string[] = [];
    // Before the host list syncs, the panels keep every entry.
    const view = renderBrowserPanels(newTaskOwner(), {
      isSynced: false,
      openTab: async (tabId) => {
        opened.push(tabId);
      },
    });

    act(() => view.result.current.right.onAddTab());
    act(() => view.result.current.right.onPick("browser"));

    const entry = view.result.current.right.tabs.at(-1);
    if (entry?.kind !== "browser") throw new Error("Expected an opened browser tab.");
    const { tabId } = entry.entry;
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual([
      ...DEFAULT_RIGHT_IDS,
      `browser:${tabId}`,
    ]);
    expect(view.result.current.right.selectedTabId).toBe(`browser:${tabId}`);
    expect(view.result.current.right.browserAddressFocus).toEqual({ tabId, request: 1 });
    expect(view.result.current.right.focusRequest).toBe(0);
    expect(opened).toEqual([tabId]);

    // The new tab keeps its place while it opens and the host list does not have it yet.
    view.setBrowser({ tabs: [], openingTabIds: new Set([tabId]) });
    expect(view.result.current.right.selectedTabId).toBe(`browser:${tabId}`);
    // Once the host lists the tab, the host list keeps its entry.
    view.setBrowser({ tabs: [hostTab(tabId)] });
    expect(view.result.current.right.selectedTabId).toBe(`browser:${tabId}`);
    // Once the tab closes, the host list decides: it leaves.
    view.setBrowser({ tabs: [] });
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(DEFAULT_RIGHT_IDS);
  });

  test("keeps a browser tab that one view opens while another view of the task is mounted", async () => {
    const owner = { kind: "task", workspaceId: "workspace-1", taskId: "task-1" } as const;
    const opened = Promise.withResolvers<BrowserTabSummary>();
    let requestedTabId: string | null = null;
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        client: {
          browserTabsList: async () => ({ tabs: [] }),
          browserStateRead: async () => ({ kind: "ready", engine: "electron_webview" }),
          browserTabOpen: (request) => {
            requestedTabId = request.tabId;
            return opened.promise;
          },
        },
      }),
    });
    const shellPlatform = createShellBridgeFixture({
      bridge: {
        browser: {
          surface: "electron",
          setPan: async () => {},
          subscribePan: () => () => {},
          zoomFactor: () => 1,
          connect: async () => ({ send: async () => {}, close: () => {} }),
          setSurface: async () => {},
          focusPage: async () => {},
          capturePage: async () => "data:image/png;base64,",
          pickFiles: async () => [],
        },
      },
    });
    // Both views use the real browser models of one runtime, as kept role views do.
    const browserWrapper = ({ children }: { children: ReactNode }) =>
      withShellPlatform(
        <ClientConnectionProvider connection={connection}>
          <BrowserRuntimeProvider>{children}</BrowserRuntimeProvider>
        </ClientConnectionProvider>,
        shellPlatform,
      );
    const view = renderHook(
      () => {
        const terminals = useMemo(() => createTerminalSessionsFixture(), []);
        const shownBrowser = useBrowserPanelModel(owner);
        const keptBrowser = useBrowserPanelModel(owner);
        return {
          shownBrowser,
          shown: useSessionPanels({
            owner,
            selectionKey: "build",
            unavailableKinds: WITHOUT_CI_CHECKS,
            terminals,
            browser: shownBrowser,
          }),
          kept: useSessionPanels({
            owner,
            selectionKey: "spec",
            unavailableKinds: WITHOUT_CI_CHECKS,
            terminals,
            browser: keptBrowser,
          }),
        };
      },
      { wrapper: browserWrapper },
    );
    await waitFor(() => expect(view.result.current.shownBrowser?.isSynced).toBe(true));

    act(() => view.result.current.shown.right.onAddTab());
    act(() => view.result.current.shown.right.onPick("browser"));

    // The kept view keeps the shared layout entry, so the shown view still selects the new tab.
    await waitFor(() => expect(requestedTabId).not.toBeNull());
    expect(view.result.current.shown.right.selectedTabId).toBe(`browser:${requestedTabId}`);
  });

  test("asks once to start each saved tab, and drops saved tabs that the host does not have", () => {
    const owner = newTaskOwner();
    saveLayout(owner, [savedBrowserEntry(TAB_1), savedBrowserEntry(TAB_2)]);
    const view = renderBrowserPanels(owner, { isSynced: false });
    const saved = hostTab(TAB_1, { started: false, live: false });

    view.setBrowser({ tabs: [saved] });
    view.setBrowser({ tabs: [saved] });
    expect(view.calls.started).toEqual([TAB_1]);
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual([
      ...DEFAULT_RIGHT_IDS,
      `browser:${TAB_1}`,
    ]);

    // After a host restart, the tab has not started again, so it starts again.
    view.setBrowser({ tabs: [hostTab(TAB_1)] });
    view.setBrowser({ tabs: [saved] });
    expect(view.calls.started).toEqual([TAB_1, TAB_1]);
  });

  test("hides a closing browser tab, and removes it once the host list no longer has it", async () => {
    const owner = newTaskOwner();
    saveLayout(owner, [savedBrowserEntry(TAB_1), savedBrowserEntry(TAB_2)]);
    const view = renderBrowserPanels(owner, { tabs: [hostTab(TAB_1), hostTab(TAB_2)] });
    act(() => view.result.current.right.onSelect(`browser:${TAB_1}`));

    await act(async () => view.result.current.right.onClose(`browser:${TAB_1}`));

    expect(view.calls.closed).toEqual([TAB_1]);
    expect(view.result.current.right.selectedTabId).toBe(`browser:${TAB_2}`);

    view.setBrowser({ tabs: [hostTab(TAB_1), hostTab(TAB_2)], closingTabIds: new Set([TAB_1]) });
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual([
      ...DEFAULT_RIGHT_IDS,
      `browser:${TAB_2}`,
    ]);

    view.setBrowser({ tabs: [hostTab(TAB_2)] });
    expect(findPanelTab(layoutStore().read(owner), `browser:${TAB_1}`)).toBeNull();
  });

  test("shows a browser tab again and reports the error when its close fails", async () => {
    await withMockedToast(async ({ toastErrorMock }) => {
      const owner = newTaskOwner();
      saveLayout(owner, [savedBrowserEntry(TAB_1)]);
      const view = renderBrowserPanels(owner, {
        tabs: [hostTab(TAB_1, { title: "Dashboard" })],
        closeTab: async () => {
          throw new Error("The host is not ready.");
        },
      });
      act(() => view.result.current.right.onSelect(`browser:${TAB_1}`));

      await act(async () => view.result.current.right.onClose(`browser:${TAB_1}`));

      expect(view.result.current.right.tabs.map((tab) => tab.id)).toContain(`browser:${TAB_1}`);
      expect(view.result.current.right.selectedTabId).toBe(`browser:${TAB_1}`);
      expect(toastErrorMock).toHaveBeenCalledWith("Could not close Dashboard", {
        description: "The host is not ready.",
      });
    });
  });

  test("opens a link of the page in a new tab at the end of the right panel and shows the panel", async () => {
    const owner = newTaskOwner();
    saveOpen(owner, "right", false);
    const addresses: Array<string | null> = [];
    let listed: () => void = () => {};
    // Before the host list syncs, the panels keep every entry.
    const view = renderBrowserPanels(owner, {
      isSynced: false,
      // The open resolves when the host list has the tab.
      openTab: (_tabId, address) => {
        addresses.push(address);
        return new Promise<void>((resolve) => {
          listed = resolve;
        });
      },
    });
    const target = inAppLinkTarget();
    if (target === null) throw new Error("Expected the page to open links in browser tabs.");

    let opened: Promise<void> = Promise.resolve();
    act(() => {
      opened = target.open("http://localhost:3000/docs");
    });

    const entry = view.result.current.right.tabs.at(-1);
    if (entry?.kind !== "browser") throw new Error("Expected a new browser tab.");
    expect(addresses).toEqual(["http://localhost:3000/docs"]);
    expect(view.result.current.right.selectedTabId).toBe(entry.id);
    expect(view.result.current.rightToggle?.isOpen).toBe(true);
    expect(view.result.current.right.browserAddressFocus).toBeNull();
    await act(async () => {
      listed();
      await opened;
    });
    view.unmount();
    expect(inAppLinkTarget()).toBeNull();
  });

  test("lets only the shown page open links in its browser tabs", () => {
    const view = renderBrowserPanels(newTaskOwner(), {}, { isActive: false });
    expect(inAppLinkTarget()).toBeNull();

    view.setActive(true);
    expect(inAppLinkTarget()).not.toBeNull();

    view.setActive(false);
    expect(inAppLinkTarget()).toBeNull();
    view.unmount();
  });

  test("gives links the reason why the page cannot open a browser tab", () => {
    const view = renderBrowserPanels(newTaskOwner(), {
      startBlockedReason: "Close a browser tab to open another one.",
    });

    expect(inAppLinkTarget()?.blockedReason).toBe("Close a browser tab to open another one.");
    view.unmount();
  });

  test("shows a hidden right panel without a focus change when an agent opens a tab", () => {
    const owner = newTaskOwner();
    saveOpen(owner, "right", false);
    const view = renderBrowserPanels(owner, {});
    const userTab = hostTab(TAB_1);

    view.setBrowser({ tabs: [userTab] });
    expect(view.result.current.right.isVisible).toBe(false);
    expect(view.result.current.right.tabs.map((tab) => tab.id)).toContain(`browser:${TAB_1}`);

    // As with the browser tab coordinator, the new tab enters the layout before the page renders.
    const agentTab = hostTab(TAB_2, {
      createdBy: "agent",
      owner: { kind: "task", workspaceId: owner.workspaceId, taskId: "task-1" },
    });
    const store = layoutStore();
    act(() => {
      store.update(owner, (layout) =>
        appendRightPanelEntry(layout, "task", browserTabEntry(TAB_2), ["build"]),
      );
      view.setBrowser({ tabs: [userTab, agentTab] });
    });

    expect(view.result.current.rightToggle?.isOpen).toBe(true);
    expect(view.result.current.right.presence).toBe("opening");
    expect(view.result.current.right.selectedTabId).toBe(`browser:${TAB_2}`);
    expect(view.result.current.right.focusRequest).toBe(0);
    expect(view.result.current.right.browserAddressFocus).toBeNull();
  });

  test("shows the bottom panel on load when it holds a saved browser tab", () => {
    const owner = newTaskOwner();
    saveLayout(owner, [], [savedBrowserEntry(TAB_1)]);

    const view = renderBrowserPanels(owner, { isSynced: false });

    expect(view.result.current.bottom.isVisible).toBe(true);
    expect(view.result.current.bottom.tabs.map((tab) => tab.id)).toEqual([`browser:${TAB_1}`]);
  });

  test("hides saved browser tabs and offers no Browser card on a page without browser tabs", () => {
    const owner = newTaskOwner();
    saveLayout(owner, [savedBrowserEntry(TAB_1)]);

    const view = renderPanels(owner, {});

    expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(DEFAULT_RIGHT_IDS);
    expect(view.result.current.right.launcher.map((entry) => entry.kind)).toEqual(["terminal"]);
    expect(findPanelTab(layoutStore().read(owner), `browser:${TAB_1}`)).not.toBeNull();
  });

  test("defers right panel visibility during draft handoff and slides it open once revealed", () => {
    const owner = newTaskOwner();
    const terminals = createTerminalSessionsFixture({ scopeKey: sessionPanelOwnerKey(owner) });
    const view = renderHook(
      ({ deferRightReveal }: { deferRightReveal: boolean }) =>
        useSessionPanels({
          owner,
          selectionKey: "build",
          unavailableKinds: WITHOUT_CI_CHECKS,
          terminals,
          deferRightReveal,
        }),
      { initialProps: { deferRightReveal: true }, wrapper },
    );

    expect(view.result.current.right.presence).toBe("closed");
    expect(view.result.current.right.isVisible).toBe(false);

    view.rerender({ deferRightReveal: false });

    expect(view.result.current.right.presence).toBe("opening");
    expect(view.result.current.right.isVisible).toBe(true);
  });
});

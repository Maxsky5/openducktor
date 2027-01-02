import { specPlanBuildWorkflow, roleDefaultPanel } from "@openducktor/workflows";

import { describe, expect, test } from "bun:test";
import type { BrowserTabSummary } from "@openducktor/contracts";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { sessionPanelContext as context, terminalTab } from "@/test-utils/session-panel-fixtures";
import {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
} from "@/test-utils/session-panel-fixtures";
import {
  addNewPanelTab,
  appendPanelTab,
  type BrowserTabEntry,
  canMovePanelTab,
  closePanelTab,
  emptySessionPanelLayout,
  findPanelTab,
  findTerminalEntry,
  movePanelTab,
  openChildPanelTab,
  type PanelTabEntry,
  pickPanelTabKind,
  reconcileSessionPanelLayout,
  removePanelEntry,
  removeViewPanelTab,
  type SessionPanelContext,
  type SessionPanelLayout,
  selectedPanelTabId,
  selectPanelTab,
  showUniquePanelTab,
  shownPanelTabs,
  sideChatEntry,
} from "./session-panel-layout";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";

const readyTab = (terminalId: string, tabId = `tab:${terminalId}`): TerminalTab => ({
  ...terminalTab(terminalId),
  tabId,
});

const ids = (layout: SessionPanelLayout, panel: "right" | "bottom", ctx: SessionPanelContext) =>
  shownPanelTabs(layout, panel, ctx).map((tab) => tab.id);

const reconciled = (ctx: SessionPanelContext, layout = emptySessionPanelLayout()) =>
  reconcileSessionPanelLayout(layout, ctx);

/** A shown layout in which the user also opened the Files tab, after Artifacts and Diffs. */
const withFiles = (ctx: SessionPanelContext) =>
  reconciled(ctx, {
    ...emptySessionPanelLayout(),
    panels: {
      right: [
        { id: "document", kind: "document" },
        { id: "diffs", kind: "diffs" },
        { id: "files", kind: "files" },
      ],
      bottom: [],
    },
  });

describe("session panel layout", () => {
  test("shows a tool call in its own right panel tab, and gives the selection back when it leaves", () => {
    const ctx = context();
    const start = selectPanelTab(withFiles(ctx), ctx, "right", "files");

    const shown = showUniquePanelTab(start, ctx, "tool_call");
    expect(ids(shown, "right", ctx)).toEqual(["document", "diffs", "files", "tool_call"]);
    expect(selectedPanelTabId(shown, "right", ctx)).toBe("tool_call");
    // A second call reuses the tab, and selects it again after the user picked another tab.
    const again = showUniquePanelTab(
      selectPanelTab(shown, ctx, "right", "diffs"),
      ctx,
      "tool_call",
    );
    expect(ids(again, "right", ctx)).toEqual(["document", "diffs", "files", "tool_call"]);
    expect(selectedPanelTabId(again, "right", ctx)).toBe("tool_call");

    const removed = removeViewPanelTab(shown, ctx, "tool_call");
    expect(ids(removed, "right", ctx)).toEqual(["document", "diffs", "files"]);
    expect(selectedPanelTabId(removed, "right", ctx)).toBe("files");
    expect(removed.closedKinds).toEqual([]);
  });

  test("hides the tool call tab while the page shows no call", () => {
    const ctx = context();
    const shown = showUniquePanelTab(withFiles(ctx), ctx, "tool_call");
    const withoutCall = context({ unavailableKinds: new Set(["ci_checks", "tool_call"]) });

    expect(ids(shown, "right", withoutCall)).toEqual(["document", "diffs", "files"]);
  });

  test("opens the default tool tabs of a task and of a chat in the right panel", () => {
    const task = context();
    const chat = context({
      ownerKind: "chat",
      selectionKey: "chat",
    });

    expect(ids(reconciled(task), "right", task)).toEqual(["document", "diffs"]);
    expect(ids(reconciled(task), "bottom", task)).toEqual([]);
    expect(ids(reconciled(chat), "right", chat)).toEqual(["diffs"]);
  });

  test("returns the same layout when nothing changes", () => {
    const ctx = context();
    const layout = reconciled(ctx);

    expect(reconcileSessionPanelLayout(layout, ctx)).toBe(layout);
  });

  test("a chat without Diffs opens on Files, and the user can close and reopen that tab", () => {
    const chat = context({
      ownerKind: "chat",
      selectionKey: "chat",
      defaultRightSelection: "files",
      unavailableKinds: new Set(["diffs"]),
    });
    const layout = reconciled(chat);
    expect(ids(layout, "right", chat)).toEqual(["files"]);
    expect(selectedPanelTabId(layout, "right", chat)).toBe("files");
    const closed = reconciled(chat, closePanelTab(layout, chat, "right", "files"));
    expect(ids(closed, "right", chat)).toEqual([]);
    const reopened = pickPanelTabKind(closed, chat, "right", { kind: "files" });
    expect(ids(reconciled(chat, reopened), "right", chat)).toEqual(["files"]);
  });

  test("selects Document for Spec, Planner, and QA, and Diffs for Builder and chats", () => {
    const layout = reconciled(context());

    for (const role of ["spec", "planner", "qa"] as const) {
      expect(
        selectedPanelTabId(
          layout,
          "right",
          context({
            selectionKey: role,
            defaultRightSelection: roleDefaultPanel(role, specPlanBuildWorkflow),
          }),
        ),
      ).toBe("document");
    }
    expect(
      selectedPanelTabId(
        layout,
        "right",
        context({
          selectionKey: "build",
          defaultRightSelection: roleDefaultPanel("build", specPlanBuildWorkflow),
        }),
      ),
    ).toBe("diffs");
  });

  test("keeps the same layout when the user selects the selected tab", () => {
    const ctx = context();
    const layout = selectPanelTab(withFiles(ctx), ctx, "right", "files");

    expect(selectPanelTab(layout, ctx, "right", "files")).toBe(layout);
  });

  test("remembers the right panel selection of each role and falls back to the first tab", () => {
    const planner = context({ selectionKey: "planner" });
    let layout = selectPanelTab(withFiles(planner), planner, "right", "files");

    expect(selectedPanelTabId(layout, "right", planner)).toBe("files");
    expect(selectedPanelTabId(layout, "right", context({ selectionKey: "spec" }))).toBe("document");

    layout = closePanelTab(layout, context({ selectionKey: "spec" }), "right", "files");
    expect(selectedPanelTabId(layout, "right", planner)).toBe("document");
  });

  test("closing the selected tab selects its right neighbor, else its left neighbor", () => {
    const ctx = context();
    let layout = selectPanelTab(withFiles(ctx), ctx, "right", "diffs");

    layout = closePanelTab(layout, ctx, "right", "diffs");
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("files");

    layout = closePanelTab(layout, ctx, "right", "files");
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("document");
    expect(layout.closedKinds).toEqual(["diffs"]);
  });

  test("keeps a closed default tab closed until the user opens it from the launcher", () => {
    const ctx = context();
    const closed = closePanelTab(reconciled(ctx), ctx, "right", "diffs");

    expect(ids(reconcileSessionPanelLayout(closed, ctx), "right", ctx)).toEqual(["document"]);

    const reopened = pickPanelTabKind(closed, ctx, "right", { kind: "diffs" });
    expect(ids(reopened, "right", ctx)).toEqual(["document", "diffs"]);
    expect(reopened.closedKinds).toEqual([]);
    expect(selectedPanelTabId(reopened, "right", ctx)).toBe("diffs");
  });

  test("opens CI Checks when it becomes available and gives it back its last position", () => {
    const withCi = context({ unavailableKinds: new Set() });
    const withoutCi = context();
    const initial = withFiles(withoutCi);

    let layout = reconcileSessionPanelLayout(initial, withCi);
    expect(ids(layout, "right", withCi)).toEqual(["document", "diffs", "files", "ci_checks"]);

    layout = movePanelTab(layout, withCi, "ci_checks", "right", {
      id: "document",
      position: "after",
    });
    expect(ids(layout, "right", withCi)).toEqual(["document", "ci_checks", "diffs", "files"]);

    layout = reconcileSessionPanelLayout(layout, withoutCi);
    expect(ids(layout, "right", withoutCi)).toEqual(["document", "diffs", "files"]);

    layout = reconcileSessionPanelLayout(layout, withCi);
    expect(ids(layout, "right", withCi)).toEqual(["document", "ci_checks", "diffs", "files"]);

    layout = closePanelTab(layout, withCi, "right", "ci_checks");
    expect(ids(reconcileSessionPanelLayout(layout, withCi), "right", withCi)).not.toContain(
      "ci_checks",
    );
  });

  test("keeps one New tab per panel and replaces it with the picked kind", () => {
    const ctx = context();
    const start = closePanelTab(withFiles(ctx), ctx, "right", "diffs");
    let layout = addNewPanelTab(start, ctx, "right");
    layout = selectPanelTab(layout, ctx, "right", "document");
    layout = addNewPanelTab(layout, ctx, "right");

    expect(ids(layout, "right", ctx)).toEqual(["document", "files", "new_tab:right"]);
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("new_tab:right");

    layout = movePanelTab(layout, ctx, "new_tab:right", "right", {
      id: "files",
      position: "before",
    });
    layout = pickPanelTabKind(layout, ctx, "right", { kind: "diffs" });

    expect(ids(layout, "right", ctx)).toEqual(["document", "diffs", "files"]);
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("diffs");
  });

  test("picking a unique kind that is open closes the New tab and selects the open tab", () => {
    const ctx = context();
    let layout = addNewPanelTab(withFiles(ctx), ctx, "right");

    layout = pickPanelTabKind(layout, ctx, "right", { kind: "files" });

    expect(ids(layout, "right", ctx)).toEqual(["document", "diffs", "files"]);
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("files");
  });

  test("puts a picked terminal in place of the New tab and binds it to its terminal", () => {
    const creating: TerminalTab = {
      tabId: "creating:1",
      terminalId: null,
      summary: null,
      label: "/repo",
      actionId: null,
      error: null,
      outcomeUnknown: false,
      requestState: "creating",
    };
    const ctx = context({ terminal: { tabs: [creating] } });
    let layout = addNewPanelTab(withFiles(ctx), ctx, "right");

    layout = pickPanelTabKind(layout, ctx, "right", { kind: "terminal", tabId: "creating:1" });
    expect(ids(layout, "right", ctx)).toEqual([
      "document",
      "diffs",
      "files",
      "terminal:creating:1",
    ]);

    const created = readyTab("terminal-1", "creating:1");
    layout = reconcileSessionPanelLayout(layout, context({ terminal: { tabs: [created] } }));
    // A later page mount finds the terminal with a new tab ID and keeps its position.
    const rediscovered = context({ terminal: { tabs: [readyTab("terminal-1")] } });
    layout = reconcileSessionPanelLayout(layout, rediscovered);

    expect(ids(layout, "right", rediscovered)).toEqual([
      "document",
      "diffs",
      "files",
      "terminal:creating:1",
    ]);
    expect(findTerminalEntry(layout, readyTab("terminal-1"))).toEqual({
      panel: "right",
      entry: {
        id: "terminal:creating:1",
        kind: "terminal",
        tabId: "tab:terminal-1",
        terminalId: "terminal-1",
      },
    });
  });

  test("opens terminals without a position in the bottom panel once the host list is known", () => {
    const tabs = [readyTab("terminal-1"), readyTab("terminal-2")];
    const unsynced = context({ terminal: { tabs, synced: false } });
    const synced = context({ terminal: { tabs } });

    expect(ids(reconciled(unsynced), "bottom", unsynced)).toEqual([]);
    expect(ids(reconciled(synced), "bottom", synced)).toEqual([
      "terminal:tab:terminal-1",
      "terminal:tab:terminal-2",
    ]);
  });

  test("keeps terminal entries until the host list proves that their terminal ended", () => {
    const tab = readyTab("terminal-1");
    const layout = reconciled(context({ terminal: { tabs: [tab] } }));

    const waiting = reconcileSessionPanelLayout(layout, context({ terminal: { synced: false } }));
    expect(waiting).toBe(layout);

    const ended = reconcileSessionPanelLayout(layout, context({ terminal: { tabs: [] } }));
    expect(ended.panels.bottom).toEqual([]);
  });

  test("hides a closing terminal but keeps its position", () => {
    const tabs = [readyTab("terminal-1"), readyTab("terminal-2")];
    const layout = reconciled(context({ terminal: { tabs } }));
    const closing = context({
      terminal: { tabs, closingIds: new Set(["tab:terminal-1"]) },
    });

    expect(ids(layout, "bottom", closing)).toEqual(["terminal:tab:terminal-2"]);
    expect(layout.panels.bottom.map((entry) => entry.id)).toEqual([
      "terminal:tab:terminal-1",
      "terminal:tab:terminal-2",
    ]);
  });

  test("moves a terminal to the other panel and selects it there", () => {
    const tabs = [readyTab("terminal-1"), readyTab("terminal-2")];
    const ctx = context({ terminal: { tabs } });
    let layout = selectPanelTab(withFiles(ctx), ctx, "bottom", "terminal:tab:terminal-1");

    layout = movePanelTab(layout, ctx, "terminal:tab:terminal-1", "right", {
      id: "diffs",
      position: "before",
    });

    expect(ids(layout, "right", ctx)).toEqual([
      "document",
      "terminal:tab:terminal-1",
      "diffs",
      "files",
    ]);
    expect(selectedPanelTabId(layout, "right", ctx)).toBe("terminal:tab:terminal-1");
    expect(selectedPanelTabId(layout, "bottom", ctx)).toBe("terminal:tab:terminal-2");
  });

  test("never puts a tab in a panel that its kind does not allow", () => {
    const ctx = context();
    const layout = withFiles(ctx);

    expect(movePanelTab(layout, ctx, "diffs", "bottom", null)).toBe(layout);
    expect(
      appendPanelTab(layout, ctx, "right", { kind: "terminal", tabId: "creating:1" }).panels.right,
    ).toHaveLength(4);
    const withNewTab = addNewPanelTab(layout, ctx, "bottom");
    expect(pickPanelTabKind(withNewTab, ctx, "bottom", { kind: "files" })).toEqual({
      ...withNewTab,
      panels: { ...withNewTab.panels, bottom: [] },
      selectedRight: { build: "files" },
    });
  });

  test("drops kinds that the owner cannot use", () => {
    const chat = context({
      ownerKind: "chat",
      selectionKey: "chat",
    });
    const fromTask: SessionPanelLayout = {
      panels: {
        right: [
          { id: "document", kind: "document" },
          { id: "files", kind: "files" },
          { id: "diffs", kind: "diffs" },
        ],
        bottom: [],
      },
      closedKinds: [],
      selectedRight: { chat: "document" },
      selectedBottom: null,
    };

    const layout = reconcileSessionPanelLayout(fromTask, chat);

    expect(ids(layout, "right", chat)).toEqual(["files", "diffs"]);
    // The remembered Document tab is gone, so the panel selects its first tab.
    expect(selectedPanelTabId(layout, "right", chat)).toBe("files");
  });

  test("selects the first tab when the remembered tab ended with the app", () => {
    // A saved layout keeps a selected terminal as a selection whose tab is gone.
    const restored: SessionPanelLayout = {
      ...emptySessionPanelLayout(),
      panels: {
        right: [
          { id: "diffs", kind: "diffs" },
          { id: "files", kind: "files" },
        ],
        bottom: [],
      },
      closedKinds: ["document"],
      selectedRight: { build: null },
    };

    expect(ids(restored, "right", context())).toEqual(["diffs", "files"]);
    expect(selectedPanelTabId(restored, "right", context())).toBe("diffs");
  });

  test("allows a reorder in each panel and a move only to a panel that the kind allows", () => {
    const tabs = [readyTab("terminal-1")];
    const ctx = context({ terminal: { tabs } });
    const layout = addNewPanelTab(reconciled(ctx), ctx, "right");

    expect(canMovePanelTab(layout, ctx, "diffs", "right")).toBe(true);
    expect(canMovePanelTab(layout, ctx, "diffs", "bottom")).toBe(false);
    expect(canMovePanelTab(layout, ctx, "terminal:tab:terminal-1", "right")).toBe(true);
    expect(canMovePanelTab(layout, ctx, "new_tab:right", "right")).toBe(true);
    expect(canMovePanelTab(layout, ctx, "new_tab:right", "bottom")).toBe(false);
    expect(canMovePanelTab(layout, ctx, "missing", "right")).toBe(false);
  });

  test("selects the first tab, not the role default, when the remembered tab closes", () => {
    const builder = context({
      selectionKey: "build",
      defaultRightSelection: roleDefaultPanel("build", specPlanBuildWorkflow),
    });
    const spec = context({ selectionKey: "spec" });
    let layout = selectPanelTab(withFiles(builder), builder, "right", "files");

    layout = closePanelTab(layout, spec, "right", "files");
    layout = reconcileSessionPanelLayout(layout, builder);

    expect(ids(layout, "right", builder)).toEqual(["document", "diffs"]);
    expect(selectedPanelTabId(layout, "right", builder)).toBe("document");
    // A role without a selection still starts on its default tab.
    expect(selectedPanelTabId(layout, "right", context({ selectionKey: "qa" }))).toBe("document");
  });

  test("selects the first tab when a moved terminal was the remembered tab of another role", () => {
    const tabs = [readyTab("terminal-1")];
    const builder = context({ selectionKey: "build", terminal: { tabs } });
    const spec = context({ selectionKey: "spec", terminal: { tabs } });
    let layout = movePanelTab(
      reconciled(builder),
      builder,
      "terminal:tab:terminal-1",
      "right",
      null,
    );

    layout = movePanelTab(layout, spec, "terminal:tab:terminal-1", "bottom", null);
    layout = reconcileSessionPanelLayout(layout, builder);

    expect(selectedPanelTabId(layout, "right", builder)).toBe("document");
  });
});

const TAB_1 = browserTabIdFixture(1);
const TAB_2 = browserTabIdFixture(2);
const TAB_3 = browserTabIdFixture(3);
const DEFAULT_RIGHT_IDS = ["document", "diffs", "files"];

const browserEntry = (tabId: string): BrowserTabEntry => ({
  id: `browser:${tabId}`,
  kind: "browser",
  tabId,
});

const hostTab = (tabId: string, overrides: Partial<BrowserTabSummary> = {}): BrowserTabSummary =>
  createBrowserTabSummaryFixture({ tabId, ...overrides });

/** A shown task layout with its default tool tabs and Files, then the given entries. */
const withEntries = (right: PanelTabEntry[], bottom: PanelTabEntry[] = []): SessionPanelLayout => {
  const base = withFiles(context());
  return { ...base, panels: { right: [...base.panels.right, ...right], bottom } };
};

describe("browser tabs in the session panel layout", () => {
  test("keeps saved browser tabs as they are until the host list is synced", () => {
    const saved = withEntries([browserEntry(TAB_1)], [browserEntry(TAB_2)]);
    const waiting = context({ browser: { synced: false } });

    expect(reconcileSessionPanelLayout(saved, waiting)).toBe(saved);
    expect(ids(saved, "right", waiting)).toEqual([...DEFAULT_RIGHT_IDS, `browser:${TAB_1}`]);
    expect(ids(saved, "bottom", waiting)).toEqual([`browser:${TAB_2}`]);
  });

  test("after sync, drops an entry whose tab the host does not have, but keeps a tab that opens", () => {
    const layout = withEntries([browserEntry(TAB_1), browserEntry(TAB_2), browserEntry(TAB_3)]);
    const ctx = context({
      browser: {
        tabs: [hostTab(TAB_1, { started: false, live: false })],
        openingIds: new Set([TAB_3]),
      },
    });

    const next = reconcileSessionPanelLayout(layout, ctx);

    expect(next.panels.right.map((entry) => entry.id)).toEqual([
      ...DEFAULT_RIGHT_IDS,
      `browser:${TAB_1}`,
      `browser:${TAB_3}`,
    ]);
    expect(shownPanelTabs(next, "right", ctx).at(-1)).toEqual({
      id: `browser:${TAB_3}`,
      kind: "browser",
      entry: browserEntry(TAB_3),
      tab: null,
    });
  });

  test("puts a host tab without an entry at the end of the right panel and keeps the selection", () => {
    const ctx = context({
      browser: {
        tabs: [hostTab(TAB_1, { createdBy: "agent" }), hostTab(TAB_2, { openerTabId: TAB_3 })],
      },
    });
    const layout = selectPanelTab(withFiles(context()), ctx, "right", "files");

    const next = reconcileSessionPanelLayout(layout, ctx);

    expect(next.panels.right.map((entry) => entry.id)).toEqual([
      ...DEFAULT_RIGHT_IDS,
      `browser:${TAB_1}`,
      `browser:${TAB_2}`,
    ]);
    expect(next.selectedRight).toEqual({ build: "files" });
  });

  test("hides a closing browser tab, and drops it once the host closed it", () => {
    const layout = withEntries([browserEntry(TAB_1)], [browserEntry(TAB_2)]);
    const closingIds = new Set([TAB_1]);
    const closing = context({ browser: { tabs: [hostTab(TAB_1), hostTab(TAB_2)], closingIds } });

    expect(reconcileSessionPanelLayout(layout, closing)).toBe(layout);
    expect(ids(layout, "right", closing)).toEqual(DEFAULT_RIGHT_IDS);
    expect(ids(layout, "bottom", closing)).toEqual([`browser:${TAB_2}`]);

    const closed = reconcileSessionPanelLayout(
      layout,
      context({ browser: { tabs: [hostTab(TAB_2)], closingIds } }),
    );
    expect(findPanelTab(closed, `browser:${TAB_1}`)).toBeNull();
    expect(closed.panels.bottom).toEqual([browserEntry(TAB_2)]);
    // A closing tab that the host still lists never comes back as a new tab.
    const removed = removePanelEntry(layout, `browser:${TAB_1}`);
    expect(reconcileSessionPanelLayout(removed, closing)).toBe(removed);
  });

  test("opens each picked browser tab as a blank user tab in place of the New tab", () => {
    const ctx = context();
    let layout = addNewPanelTab(reconciled(ctx), ctx, "bottom");

    layout = pickPanelTabKind(layout, ctx, "bottom", { kind: "browser", tabId: TAB_1 });
    layout = pickPanelTabKind(layout, ctx, "bottom", { kind: "browser", tabId: TAB_2 });

    expect(layout.panels.bottom).toEqual([browserEntry(TAB_1), browserEntry(TAB_2)]);
    expect(selectedPanelTabId(layout, "bottom", ctx)).toBe(`browser:${TAB_2}`);
    expect(layout.closedKinds).toEqual([]);
  });

  test("removes a closed browser tab and forgets its selection", () => {
    const ctx = context();
    let layout = withEntries([browserEntry(TAB_1), browserEntry(TAB_2)], [browserEntry(TAB_3)]);
    layout = selectPanelTab(layout, ctx, "right", `browser:${TAB_1}`);
    layout = selectPanelTab(layout, ctx, "bottom", `browser:${TAB_3}`);

    const removed = removePanelEntry(
      removePanelEntry(layout, `browser:${TAB_1}`),
      `browser:${TAB_3}`,
    );

    expect(ids(removed, "right", ctx)).toEqual([...DEFAULT_RIGHT_IDS, `browser:${TAB_2}`]);
    expect(removed.panels.bottom).toEqual([]);
    expect(removed.selectedRight).toEqual({ build: null });
    expect(removed.selectedBottom).toBeNull();
    expect(removePanelEntry(removed, `browser:${TAB_1}`)).toBe(removed);
  });

  test("moves browser tabs between panels like terminal tabs", () => {
    const ctx = context();
    const layout = withEntries([browserEntry(TAB_1)], [browserEntry(TAB_2)]);

    expect(canMovePanelTab(layout, ctx, `browser:${TAB_1}`, "bottom")).toBe(true);
    const moved = movePanelTab(layout, ctx, `browser:${TAB_1}`, "bottom", {
      id: `browser:${TAB_2}`,
      position: "before",
    });

    expect(moved.panels.bottom.map((entry) => entry.id)).toEqual([
      `browser:${TAB_1}`,
      `browser:${TAB_2}`,
    ]);
    expect(selectedPanelTabId(moved, "bottom", ctx)).toBe(`browser:${TAB_1}`);
  });

  test("resolves a browser tab with its host tab, and hides browser tabs on a page without them", () => {
    const tab = hostTab(TAB_2);
    const layout = withEntries([browserEntry(TAB_1)], [browserEntry(TAB_2)]);

    expect(shownPanelTabs(layout, "bottom", context({ browser: { tabs: [tab] } }))).toEqual([
      { id: `browser:${TAB_2}`, kind: "browser", entry: browserEntry(TAB_2), tab },
    ]);

    const withoutBrowser = context({
      unavailableKinds: new Set(["ci_checks", "browser"]),
      browser: { synced: false },
    });
    expect(ids(layout, "right", withoutBrowser)).toEqual(DEFAULT_RIGHT_IDS);
    expect(ids(layout, "bottom", withoutBrowser)).toEqual([]);
    expect(reconcileSessionPanelLayout(layout, withoutBrowser)).toBe(layout);
  });
});

describe("subagent tabs in the session panel layout", () => {
  const subagentEntry = (id: string) => ({
    kind: "subagent" as const,
    id,
    parentKey: "parent",
    // SAFETY: The layout rules read only the kind, ID, and parent key of a subagent entry.
    row: {} as Extract<PanelTabEntry, { kind: "subagent" }>["row"],
  });
  const childContext = (rows: readonly SideChatRow[]) =>
    context({
      children: { parentKey: "parent", inventory: null, rows, startBlockedReason: null },
    });
  const sideChatRow = (id: string, subagent: boolean) =>
    // SAFETY: The placement rules read only the ID and the subagent ID of a side chat row.
    ({ sideChat: subagent ? { id, subagentId: id } : { id } }) as SideChatRow;

  test("opens a subagent in the given panel and moves its open tab there", () => {
    const ctx = childContext([]);
    const entry = subagentEntry("subagent:one");
    const inBottom = openChildPanelTab(reconciled(ctx), "task", "build", entry, "bottom");
    expect(ids(inBottom, "bottom", ctx)).toEqual(["subagent:one"]);
    expect(selectedPanelTabId(inBottom, "bottom", ctx)).toBe("subagent:one");

    const moved = openChildPanelTab(inBottom, "task", "build", entry, "right");
    expect(ids(moved, "bottom", ctx)).toEqual([]);
    expect(ids(moved, "right", ctx).at(-1)).toBe("subagent:one");
    expect(selectedPanelTabId(moved, "right", ctx)).toBe("subagent:one");
  });

  test("selects an open subagent tab in its panel when the place is not given", () => {
    const ctx = childContext([]);
    const entry = subagentEntry("subagent:one");
    const inBottom = openChildPanelTab(reconciled(ctx), "task", "build", entry, "bottom");
    const opened = openChildPanelTab(inBottom, "task", "build", entry);
    expect(ids(opened, "right", ctx)).not.toContain("subagent:one");
    expect(selectedPanelTabId(opened, "bottom", ctx)).toBe("subagent:one");
  });

  test("replaces the New tab of the panel that it opens in, and closes it on a reopen", () => {
    const ctx = childContext([]);
    const one = subagentEntry("subagent:one");
    const two = subagentEntry("subagent:two");
    const withNewTab = addNewPanelTab(reconciled(ctx), ctx, "bottom");
    const opened = openChildPanelTab(withNewTab, "task", "build", one, "bottom");
    expect(ids(opened, "bottom", ctx)).toEqual(["subagent:one"]);

    const right = addNewPanelTab(openChildPanelTab(opened, "task", "build", two), ctx, "right");
    const inPanel = openChildPanelTab(right, "task", "build", two, "right");
    expect(ids(inPanel, "right", ctx)).toContain("new_tab:right");
    const fromOutside = openChildPanelTab(right, "task", "build", two);
    expect(ids(fromOutside, "right", ctx)).not.toContain("new_tab:right");
    expect(selectedPanelTabId(fromOutside, "right", ctx)).toBe("subagent:two");
  });

  test("lets a subagent side chat move to the bottom panel, but not a user side chat", () => {
    const ctx = childContext([sideChatRow("managed", true), sideChatRow("user", false)]);
    let layout = reconciled(ctx);
    for (const id of ["managed", "user"]) {
      layout = openChildPanelTab(layout, "task", "build", sideChatEntry(id));
    }
    expect(canMovePanelTab(layout, ctx, "side_chat:managed", "bottom")).toBe(true);
    expect(canMovePanelTab(layout, ctx, "side_chat:user", "bottom")).toBe(false);
    const moved = movePanelTab(layout, ctx, "side_chat:managed", "bottom", null);
    expect(reconcileSessionPanelLayout(moved, ctx).panels.bottom).toContainEqual(
      sideChatEntry("managed"),
    );
  });

  test("keeps a side chat in the bottom panel until its row is known", () => {
    const entry = sideChatEntry("managed");
    const layout: SessionPanelLayout = {
      ...emptySessionPanelLayout(),
      panels: { right: [], bottom: [entry] },
    };
    expect(reconcileSessionPanelLayout(layout, childContext([])).panels.bottom).toEqual([entry]);
    const user = childContext([sideChatRow("managed", false)]);
    expect(reconcileSessionPanelLayout(layout, user).panels.bottom).toEqual([]);
  });

  test("opens one Subagents tab in the right panel, and selects it where it is", () => {
    const ctx = childContext([]);
    const first = showUniquePanelTab(reconciled(ctx), ctx, "subagents");
    expect(selectedPanelTabId(first, "right", ctx)).toBe("subagents");

    const moved = movePanelTab(first, ctx, "subagents", "bottom", null);
    const again = showUniquePanelTab(moved, ctx, "subagents");
    expect(ids(again, "right", ctx)).not.toContain("subagents");
    expect(selectedPanelTabId(again, "bottom", ctx)).toBe("subagents");
    expect(canMovePanelTab(again, ctx, "subagents", "right")).toBe(true);
  });
});

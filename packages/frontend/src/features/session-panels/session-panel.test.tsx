import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createShortcutLabelStore } from "@/features/shortcuts/shortcut-label-store";
import { ShortcutLabels } from "@/test-utils/shortcut-labels";
import { Command } from "lucide-react";
import { useCommandPalettePageCommand } from "../command-palette/command-palette-context";
import { ShortcutButton } from "../shortcuts/shortcut-controls";
import { ShortcutTestProviders } from "@/test-utils/shortcut-providers";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { useShortcutDispatch } from "../shortcuts/use-shortcut-dispatch";
import { trackOpenDialog } from "@/components/ui/open-dialogs";
import { CommandPaletteRegistryContext } from "../command-palette/command-palette-registry-context";
import { CommandPaletteContext } from "../command-palette/command-palette-context";
import type { CommandPalettePageCommand } from "../command-palette/command-palette-types";
import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  type BrowserTabSummary,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalSummary,
} from "@openducktor/contracts";
import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { type ReactElement, useCallback, useState } from "react";
import type { TerminalTab } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
  createTerminalSessionsFixture,
  createSessionPanelFixture,
  createSessionPanelsFixture,
} from "@/test-utils/session-panel-fixtures";
import { createTerminalActivityStore } from "@openducktor/frontend-core/terminals/terminal-activity-store";
import { createTerminalTransportController } from "@openducktor/frontend-core/terminals/terminal-transport-controller";
import { SessionPanel } from "./session-panel";
import {
  SessionViewContext,
  SessionViewShownContext,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { BrowserTabViewProps } from "./use-session-panel-browser-tabs";
import type { ResolvedBrowserTab, ResolvedPanelTab } from "./session-panel-layout";
import { SessionPanelsRoot } from "./session-panels-root";
import { ShellPlatformContext } from "@/lib/shell-platform";
import { createUnavailableShellBridge } from "@/lib/shell-bridge";

const terminal: TerminalTab = {
  tabId: "tab:terminal-1",
  terminalId: "terminal-1",
  summary: {
    terminalId: "terminal-1",
    label: "bun run dev",
    context: { workspaceId: "repo", taskId: "task-1" },
    initialWorkingDir: "/repo",
    createdAt: "2026-10-09T00:00:00.000Z",
    lifecycle: "running",
    exit: null,
    startedBy: "user",
  } satisfies TerminalSummary,
  awaitingLifecycleSync: false,
  error: null,
  requestState: "ready",
};

// The tab strip reads the host client of its connection for terminal restarts.
const renderWithConnection = (ui: ReactElement) => render(ui, { wrapper: QueryProvider });

const toolTabs = {
  diffs: { content: <p>Diff content</p> },
  files: { content: <p>File tree</p> },
};

test("an inactive panel root closes its terminal confirmation and keeps its content mounted", () => {
  const confirm = mock(() => {});
  let showConfirmation!: () => void;
  function Harness({
    isActive,
    hideCandidate = true,
  }: {
    isActive: boolean;
    hideCandidate?: boolean;
  }) {
    const [candidate, setCandidate] = useState<TerminalTab | null>(terminal);
    showConfirmation = () => setCandidate(terminal);
    const cancel = useCallback(() => setCandidate(null), []);
    const panels = createSessionPanelsFixture({
      terminalClose: {
        candidate: hideCandidate && !isActive ? null : candidate,
        isConfirming: false,
        onCancel: cancel,
        onConfirm: confirm,
      },
    });
    return (
      <SessionPanelsRoot panels={panels} isActive={isActive}>
        <input data-testid="kept-content" />
      </SessionPanelsRoot>
    );
  }
  const view = renderWithConnection(<Harness isActive />);
  const content = view.getByTestId("kept-content");
  const dialog = view.getByRole("dialog", { name: "Stop and close bun run dev?" });
  view.rerender(<Harness isActive={false} />);
  expect(dialog.isConnected).toBe(false);
  expect(content.isConnected).toBe(true);
  view.rerender(<Harness isActive />);
  expect(view.queryAllByRole("dialog").length).toBe(0);
  view.rerender(<Harness isActive={false} hideCandidate={false} />);
  act(() => showConfirmation());
  view.rerender(<Harness isActive hideCandidate={false} />);
  expect(view.queryAllByRole("dialog").length).toBe(0);
  expect(view.getByTestId("kept-content")).toBe(content);
  expect(confirm).not.toHaveBeenCalled();
  view.unmount();
});

test("a hidden panel root closes its terminal confirmation before its content turns inactive", () => {
  const cancel = mock(() => {});
  const root = (isShown: boolean) => (
    <SessionViewContext value={{ id: "view", isActive: true }}>
      <SessionViewShownContext value={isShown}>
        <SessionPanelsRoot
          panels={createSessionPanelsFixture({
            terminalClose: {
              candidate: terminal,
              isConfirming: false,
              onCancel: cancel,
              onConfirm: () => {},
            },
          })}
        >
          <input data-testid="kept-content" />
        </SessionPanelsRoot>
      </SessionViewShownContext>
    </SessionViewContext>
  );
  const view = renderWithConnection(root(true));
  expect(view.getByRole("dialog", { name: "Stop and close bun run dev?" })).toBeDefined();
  view.rerender(root(false));
  expect(view.queryAllByRole("dialog")).toHaveLength(0);
  expect(cancel).toHaveBeenCalled();
  view.unmount();
});

describe("SessionPanel", () => {
  test("keeps menu shortcuts in their panel and hides them while typing", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(["keyboard-shortcuts"], {
      version: 1,
      overrides: {
        "task-edit": {
          key: { kind: "logical", key: "F9" },
          ctrl: true,
          mod: false,
          alt: false,
          shift: true,
        },
      },
    });
    const close = mock(() => {});
    const edit = mock(() => {});
    function Routing() {
      useCommandPalettePageCommand({
        id: "task-edit",
        label: "Edit task",
        icon: Command,
        keywords: [],
        target: { kind: "task", key: "task-1" },
        run: edit,
      });
      useShortcutDispatch({
        platform: "linux",
        isOpen: false,
        open: () => {},
        close: () => {},
        runAfterClose: (run) => run(),
      });
      return (
        <ShortcutButton shortcutId="task-edit" title="Edit task">
          Edit task
        </ShortcutButton>
      );
    }
    const view = render(
      <ShortcutTestProviders connection={connection}>
        <Routing />
        <SessionPanel
          model={createSessionPanelFixture({
            tabs: [
              { id: "files", kind: "files" },
              { id: "diffs", kind: "diffs" },
            ],
            selectedTabId: "files",
            onClose: close,
          })}
          toolTabs={{ files: { content: <input aria-label="Find a file" /> } }}
        />
      </ShortcutTestProviders>,
    );
    try {
      const tab = screen.getByRole("tab", { name: "Files" });
      const closeButton = screen.getByRole("button", { name: "Close Files" });
      act(() => tab.focus());
      await waitFor(() => expect(closeButton.title).toContain("Ctrl+Shift+X"));
      const editButton = screen.getByRole("button", { name: "Edit task" });
      await waitFor(() => expect(editButton.title).toBe("Edit task (Ctrl+Shift+F9)"));
      const input = screen.getByRole("textbox", { name: "Find a file" });
      act(() => input.focus());
      expect(document.activeElement).toBe(input);
      await waitFor(() => expect(editButton.title).toBe("Edit task"));
      expect(closeButton.title).toContain("Ctrl+Shift+X");
      expect(fireEvent.keyDown(input, { key: "F9", ctrlKey: true, shiftKey: true })).toBe(true);
      expect(edit).not.toHaveBeenCalled();
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Diffs" }));
      const otherItem = await screen.findByRole("menuitem", { name: "Close tab" });
      act(() => otherItem.focus());
      expect(otherItem.textContent).not.toContain("Ctrl+Shift+X");
      expect(fireEvent.keyDown(otherItem, { key: "X", ctrlKey: true, shiftKey: true })).toBe(true);
      expect(close).not.toHaveBeenCalled();
      fireEvent.keyDown(otherItem, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Close tab" })).toBeNull());
      fireEvent.contextMenu(tab);
      const item = await screen.findByRole("menuitem", { name: "Close tab" });
      act(() => item.focus());
      await waitFor(() => expect(item.textContent).toContain("Ctrl+Shift+X"));
      expect(fireEvent.keyDown(item, { key: "X", ctrlKey: true, shiftKey: true })).toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledWith("files");
      await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Close tab" })).toBeNull());
      act(() => editButton.focus());
      await waitFor(() => expect(editButton.title).toBe("Edit task (Ctrl+Shift+F9)"));
      expect(fireEvent.keyDown(window, { key: "X", ctrlKey: true, shiftKey: true })).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  test.each(["remaining tab", "composer"] as const)(
    "returns focus to the %s after its shortcut closes a panel tab",
    async (destination) => {
      const hasRemainingTab = destination === "remaining tab";
      const commands = new Map<string, CommandPalettePageCommand>();
      const focusComposer = mock((_id: string) => {});
      const registerPageCommand = (command: CommandPalettePageCommand) => {
        commands.set(command.id, command);
        return () => {
          commands.delete(command.id);
        };
      };
      function Harness() {
        const [open, setOpen] = useState(true);
        const tabs: ResolvedPanelTab[] = hasRemainingTab ? [{ id: "files", kind: "files" }] : [];
        if (open) tabs.push({ id: "new_tab:bottom", kind: "new_tab" });
        return (
          <CommandPaletteRegistryContext
            value={{
              pageCommands: [],
              listedCommands: [],
              shortcutLabels: createShortcutLabelStore(),
              subscribe: () => () => {},
              invalidatePageCommands: () => {},
              registerPageCommand,
            }}
          >
            <CommandPaletteContext
              value={{
                platform: "linux",
                open: () => {},
                runPageCommand: focusComposer,
              }}
            >
              <SessionPanel
                model={createSessionPanelFixture({
                  panel: "bottom",
                  tabs,
                  selectedTabId: open ? "new_tab:bottom" : hasRemainingTab ? "files" : null,
                  onClose: () => setOpen(false),
                })}
              />
            </CommandPaletteContext>
          </CommandPaletteRegistryContext>
        );
      }
      const view = renderWithConnection(<Harness />);
      const remainingTab = hasRemainingTab ? screen.getByRole("tab", { name: "Files" }) : null;
      const rect = new DOMRect(0, 0, 80, 28);
      const layout = remainingTab
        ? spyOn(remainingTab, "getClientRects").mockReturnValue({
            0: rect,
            length: 1,
            item: () => rect,
            [Symbol.iterator]: () => [rect][Symbol.iterator](),
          })
        : null;
      try {
        act(() => screen.getByRole("tab", { name: "New tab" }).focus());
        act(() => commands.get("close-panel-tab")?.run());
        if (remainingTab) {
          await waitFor(() => expect(document.activeElement === remainingTab).toBe(true), {
            timeout: 300,
          });
          expect(focusComposer).not.toHaveBeenCalled();
        } else {
          await waitFor(() => expect(focusComposer).toHaveBeenCalledWith("focus-composer"));
        }
        // A later dialog must not move the focus again.
        const elsewhere = document.createElement("button");
        document.body.append(elsewhere);
        act(() => elsewhere.focus());
        trackOpenDialog(Symbol("later dialog"))();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        expect(document.activeElement === elsewhere).toBe(true);
        expect(focusComposer).toHaveBeenCalledTimes(hasRemainingTab ? 0 : 1);
        elsewhere.remove();
      } finally {
        view.unmount();
        layout?.mockRestore();
      }
    },
  );

  test("a view that shows again paints its panel before its content turns active", () => {
    const model = createSessionPanelFixture();
    const panel = (isShown: boolean, isActive: boolean) => (
      <SessionViewContext value={{ id: "view", isActive }}>
        <SessionViewShownContext value={isShown}>
          <SessionPanel model={model} isShown={isShown} />
        </SessionViewShownContext>
      </SessionViewContext>
    );
    const view = renderWithConnection(panel(true, true));
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
    view.rerender(panel(false, false));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    // The content turns active one frame after the view shows.
    view.rerender(panel(true, false));
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
  });

  test("keeps the tool content of a kept view mounted across a switch", () => {
    let mounts = 0;
    function Content(): ReactElement {
      const [mount] = useState(() => {
        mounts += 1;
        return mounts;
      });
      return <p data-testid="tool-content">Diff content, mount {mount}</p>;
    }
    const model = createSessionPanelFixture({
      tabs: [{ id: "diffs", kind: "diffs" }],
      selectedTabId: "diffs",
    });
    const panel = (isShown: boolean) => (
      <SessionViewContext value={{ id: "view", isActive: isShown }}>
        <SessionViewShownContext value={isShown}>
          <div style={{ display: isShown ? undefined : "none" }}>
            <SessionPanel model={model} toolTabs={{ diffs: { content: <Content /> } }} />
          </div>
        </SessionViewShownContext>
      </SessionViewContext>
    );
    const view = renderWithConnection(panel(true));
    const content = view.getByTestId("tool-content");
    expect(mounts).toBe(1);

    view.rerender(panel(false));
    view.rerender(panel(true));

    expect(mounts).toBe(1);
    expect(view.getByTestId("tool-content")).toBe(content);
    view.unmount();
  });

  test("shows each tab with its label, the selected tab, and a close button", () => {
    renderWithConnection(<SessionPanel model={createSessionPanelFixture()} toolTabs={toolTabs} />);

    const tablist = screen.getByRole("tablist", { name: "Right panel tabs" });
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Diffs", "Files"]);
    expect(screen.getByRole("tab", { name: "Diffs" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Close Diffs" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Close Files" })).toBeDefined();
    expect(screen.getByRole("button", { name: "New tab in the right panel" })).toBeDefined();
  });

  test("keeps the neutral keyboard focus ring inside the tab strip", () => {
    renderWithConnection(<SessionPanel model={createSessionPanelFixture()} toolTabs={toolTabs} />);

    const tab = screen.getByRole("tab", { name: "Diffs" });
    expect(tab.className).toContain("outline-none");
    expect(tab.classList.contains("focus-visible:ring-inset")).toBe(true);
    expect(tab.classList.contains("focus-visible:ring-1")).toBe(true);
    expect(tab.classList.contains("focus-visible:ring-ring")).toBe(true);
    expect(tab.className).not.toMatch(/(?:^|\s)focus:ring/);
  });

  test("offers Restart in the tab header only for the selected terminal", () => {
    const store = createTerminalActivityStore();
    for (const message of [
      { version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_start" },
      { version: TERMINAL_PROTOCOL_VERSION, type: "activity_snapshot_end" },
      {
        version: TERMINAL_PROTOCOL_VERSION,
        runnerId: TEST_RUNNER_ID,
        type: "activity_updated",
        activity: { summary: terminal.summary, command: "bun dev", restartable: true },
      },
    ] as const)
      store.apply(message);
    const controller = {
      ...createTerminalTransportController(
        { connect: async () => ({ send: async () => {}, close: () => {} }) },
        () => {},
      ),
      readActivity: store.read,
      subscribeActivity: store.subscribe,
    };
    const model = createSessionPanelFixture({
      tabs: [
        { id: "files", kind: "files" },
        { id: "terminal-1", kind: "terminal", terminal },
      ],
      selectedTabId: "terminal-1",
      terminals: createTerminalSessionsFixture({ controller }),
    });
    const view = renderWithConnection(<SessionPanel model={model} toolTabs={toolTabs} />);
    const add = screen.getByRole("button", { name: "New tab in the right panel" });
    expect(
      add.parentElement?.contains(screen.getByRole("button", { name: "Restart command" })),
    ).toBe(true);
    view.rerender(
      <SessionPanel model={{ ...model, selectedTabId: "files" }} toolTabs={toolTabs} />,
    );
    expect(screen.queryByRole("button", { name: "Restart command" })).toBeNull();
    view.rerender(<SessionPanel model={model} toolTabs={toolTabs} />);
    expect(screen.getByRole("button", { name: "Restart command" })).toBeDefined();
  });

  test("keeps Files mounted while another tab shows, and mounts other tools only when selected", () => {
    renderWithConnection(<SessionPanel model={createSessionPanelFixture()} toolTabs={toolTabs} />);

    expect(screen.getByText("Diff content")).toBeDefined();
    expect(screen.getByText("File tree").closest("[hidden]")).not.toBeNull();
  });

  test("selects, closes, and adds tabs through the panel model", () => {
    const onSelect = mock((_entryId: string) => {});
    const onClose = mock((_entryId: string) => {});
    const onAddTab = mock(() => {});
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({ onSelect, onClose, onAddTab })}
        toolTabs={toolTabs}
      />,
    );

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), { button: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Close Diffs" }));
    fireEvent.click(screen.getByRole("button", { name: "New tab in the right panel" }));

    expect(onSelect).toHaveBeenCalledWith("files");
    expect(onClose).toHaveBeenCalledWith("diffs");
    expect(onAddTab).toHaveBeenCalledTimes(1);
  });

  test("shows the New tab launcher in an empty right panel and in a New tab", () => {
    const onPick = mock((_kind: string) => {});
    const launcher = [
      { kind: "diffs" as const, disabledReason: null },
      { kind: "terminal" as const, disabledReason: "Close a terminal to start another." },
    ];
    const view = renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({ tabs: [], selectedTabId: null, launcher, onPick })}
      />,
    );

    const diffsCard = screen.getByRole("button", { name: "Diffs" });
    expect(diffsCard.textContent).toContain("Review the code changes.");
    fireEvent.click(diffsCard);
    const terminalEntry = screen.getByRole("button", { name: "Terminal" });
    expect(terminalEntry.hasAttribute("disabled")).toBe(true);
    const reasonId = terminalEntry.getAttribute("aria-describedby");
    expect(reasonId ? document.getElementById(reasonId)?.textContent : null).toBe(
      "Close a terminal to start another.",
    );
    expect(onPick).toHaveBeenCalledWith("diffs");

    view.rerender(
      <SessionPanel
        model={createSessionPanelFixture({
          tabs: [{ id: "new_tab:right", kind: "new_tab" }],
          selectedTabId: "new_tab:right",
          launcher,
          onPick,
        })}
      />,
    );
    expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "Open a tab" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Tools" })).toBeNull();
  });

  test("offers to move a terminal to the other panel from its actions menu", () => {
    const onMove = mock((_entryId: string, _to: string) => {});
    const bottom = createSessionPanelFixture({
      panel: "bottom",
      tabs: [{ id: "terminal:tab:terminal-1", kind: "terminal", terminal }],
      selectedTabId: "terminal:tab:terminal-1",
      onHide: () => {},
    });
    renderWithConnection(
      <SessionPanelsRoot
        panels={createSessionPanelsFixture({
          bottom,
          canMove: (_entryId, to) => to === "right",
          onMove,
        })}
      >
        <SessionPanel model={bottom} />
      </SessionPanelsRoot>,
    );
    const tab = screen.getByRole("tab", { name: "bun run dev, Running" });

    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to right panel" }));

    expect(onMove).toHaveBeenCalledWith("terminal:tab:terminal-1", "right");
    expect(screen.getByRole("button", { name: "Back to workspace" })).toBeDefined();
  });

  test("does not offer a move for a tab that only one panel allows", async () => {
    renderWithConnection(<SessionPanel model={createSessionPanelFixture()} toolTabs={toolTabs} />);

    await act(async () => {
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Diffs" }));
    });

    expect(screen.queryByRole("menuitem", { name: /Move to/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Close tab" })).toBeDefined();
  });

  test("offers the close group, with each action off when it has no tab to close", async () => {
    const onBulkClose = mock((_entryId: string, _scope: string) => {});
    renderWithConnection(
      <SessionPanel model={createSessionPanelFixture({ onBulkClose })} toolTabs={toolTabs} />,
    );

    await act(async () => {
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Files" }));
    });
    const menu = within(screen.getByRole("menu"));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Close tab",
      "Close other tabs",
      "Close tabs to the right",
      "Close all tabs",
    ]);
    const disabled = (name: string) =>
      menu.getByRole("menuitem", { name }).getAttribute("data-disabled") !== null;
    expect(disabled("Close other tabs")).toBe(false);
    // Files is the last tab, so no tab is to its right.
    expect(disabled("Close tabs to the right")).toBe(true);
    fireEvent.click(menu.getByRole("menuitem", { name: "Close other tabs" }));
    expect(onBulkClose).toHaveBeenCalledWith("files", "others");
  });

  test("offers the page of a browser tab to the system browser and the clipboard", async () => {
    const opened: string[] = [];
    const tab: ResolvedBrowserTab = {
      id: "browser:tab-1",
      kind: "browser",
      entry: { id: "browser:tab-1", kind: "browser", tabId: browserTabIdFixture(1) },
      tab: createBrowserTabSummaryFixture({ url: "https://example.com/docs" }),
    };
    renderWithConnection(
      <ShellPlatformContext
        value={{
          ...createUnavailableShellBridge(),
          openExternalUrl: async (url) => void opened.push(url),
        }}
      >
        <SessionPanel model={createSessionPanelFixture({ tabs: [tab], selectedTabId: tab.id })} />
      </ShellPlatformContext>,
    );

    const [browserTab] = screen.getAllByRole("tab");
    if (!browserTab) throw new Error("Expected the browser tab.");
    await act(async () => {
      fireEvent.contextMenu(browserTab);
    });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open in system browser",
      "Copy URL",
      "Close tab",
      "Close other tabs",
      "Close tabs to the right",
      "Close all tabs",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Open in system browser" }));
    });
    expect(opened).toEqual(["https://example.com/docs"]);
  });

  test("shows the effective close assignment only for the selected panel tab", async () => {
    let label: string | null = "Ctrl+Shift+X";
    const panel = () => (
      <ShortcutLabels labels={{ "close-panel-tab": label }}>
        <CommandPaletteContext
          value={{
            open: () => {},
            platform: "linux",
          }}
        >
          <SessionPanel
            model={createSessionPanelFixture({
              tabs: [
                { id: "diffs", kind: "diffs" },
                { id: "files", kind: "files" },
              ],
              selectedTabId: "diffs",
            })}
            toolTabs={toolTabs}
          />
        </CommandPaletteContext>
      </ShortcutLabels>
    );
    const view = renderWithConnection(panel());
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Diffs" }));
    });
    expect(screen.getByRole("menuitem", { name: "Close tab" }).textContent).toContain(
      "Ctrl+Shift+X",
    );
    label = "Ctrl+Shift+F10";
    view.rerender(panel());
    expect(screen.getByRole("menuitem", { name: "Close tab" }).textContent).toContain(
      "Ctrl+Shift+F10",
    );
    label = null;
    view.rerender(panel());
    expect(screen.getByRole("menuitem", { name: "Close tab" }).textContent).toBe("Close tab");
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Close tab" }), { key: "Escape" });
    label = "Ctrl+Shift+X";
    view.rerender(panel());
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Files" }));
    });
    expect(screen.getByRole("menuitem", { name: "Close tab" }).textContent).toBe("Close tab");
  });

  test("shows the full tab label only when the tab cuts it off, above a bottom panel tab", async () => {
    const bottom = createSessionPanelFixture({
      panel: "bottom",
      tabs: [
        { id: "diffs", kind: "diffs" },
        { id: "terminal:tab:terminal-1", kind: "terminal", terminal },
      ],
      selectedTabId: "diffs",
    });
    renderWithConnection(<SessionPanel model={bottom} toolTabs={toolTabs} />);
    const terminalTab = screen.getByRole("tab", { name: "bun run dev, Running" });
    const terminalLabel = within(terminalTab).getByText("bun run dev");
    // The test DOM has no layout, so the label width tells the tab that it cuts the label off.
    Object.defineProperty(terminalLabel, "scrollWidth", { configurable: true, value: 240 });
    Object.defineProperty(terminalLabel, "clientWidth", { configurable: true, value: 120 });

    await act(async () => {
      fireEvent.focus(screen.getByRole("tab", { name: "Diffs" }));
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.blur(screen.getByRole("tab", { name: "Diffs" }));

    await act(async () => {
      fireEvent.focus(terminalTab);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("bun run dev");
    expect(document.querySelector('[data-slot="tooltip-content"]')?.getAttribute("data-side")).toBe(
      "top",
    );
  });

  test("closes an open tab menu when the view hides and keeps it closed on return", async () => {
    const model = createSessionPanelFixture();
    const panel = (isShown: boolean) => (
      <SessionViewContext value={{ id: "view", isActive: isShown }}>
        <SessionViewShownContext value={isShown}>
          <SessionPanel model={model} toolTabs={toolTabs} />
        </SessionViewShownContext>
      </SessionViewContext>
    );
    const view = renderWithConnection(panel(true));

    await act(async () => {
      fireEvent.contextMenu(screen.getByRole("tab", { name: "Diffs" }));
    });
    expect(screen.getByRole("menuitem", { name: "Close tab" })).toBeDefined();

    view.rerender(panel(false));
    view.rerender(panel(true));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Close tab" })).toBeNull();
    view.unmount();
  });

  test("closes a tab tooltip when the view hides and keeps it closed on return", async () => {
    const model = createSessionPanelFixture();
    const panel = (isShown: boolean) => (
      <SessionViewContext value={{ id: "view", isActive: isShown }}>
        <SessionViewShownContext value={isShown}>
          <SessionPanel model={model} toolTabs={toolTabs} />
        </SessionViewShownContext>
      </SessionViewContext>
    );
    const view = renderWithConnection(panel(true));
    const tab = screen.getByRole("tab", { name: "Diffs" });
    const label = within(tab).getByText("Diffs");
    // The test DOM has no layout, so the label width tells the tab that it cuts the label off.
    Object.defineProperty(label, "scrollWidth", { configurable: true, value: 240 });
    Object.defineProperty(label, "clientWidth", { configurable: true, value: 120 });

    await act(async () => {
      fireEvent.focus(tab);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Diffs");

    view.rerender(panel(false));
    view.rerender(panel(true));

    expect(screen.queryByRole("tooltip")).toBeNull();
    view.unmount();
  });

  test("updates the new-tab assignment and closes its tooltip when the view hides", async () => {
    const model = createSessionPanelFixture();
    let shortcut: string | null = "Ctrl+Alt+Enter";
    const panel = (isShown: boolean) => (
      <ShortcutLabels labels={{ "new-right-tab": shortcut }}>
        <CommandPaletteContext
          value={{
            open: () => {},
            platform: "linux",
          }}
        >
          <SessionViewContext value={{ id: "view", isActive: isShown }}>
            <SessionViewShownContext value={isShown}>
              <SessionPanel model={model} toolTabs={toolTabs} />
            </SessionViewShownContext>
          </SessionViewContext>
        </CommandPaletteContext>
      </ShortcutLabels>
    );
    const view = renderWithConnection(panel(true));
    const addTab = screen.getByRole("button", { name: "New tab in the right panel" });

    await act(async () => {
      fireEvent.focus(addTab);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("New tab Ctrl+Alt+Enter");
    shortcut = "Ctrl+Shift+Enter";
    view.rerender(panel(true));
    expect(screen.getByRole("tooltip").textContent).toBe("New tab Ctrl+Shift+Enter");
    shortcut = null;
    view.rerender(panel(true));
    expect(screen.getByRole("tooltip").textContent).toBe("New tab");

    view.rerender(panel(false));
    view.rerender(panel(true));

    expect(screen.queryByRole("tooltip")).toBeNull();
    view.unmount();
  });

  test("names a tool tab with its status when the page gives one", () => {
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({
          tabs: [{ id: "ci_checks", kind: "ci_checks" }],
          selectedTabId: "ci_checks",
        })}
        toolTabs={{
          ci_checks: {
            content: <p>Checks</p>,
            ariaLabel: "CI Checks, failing checks",
            indicator: <span data-testid="ci-indicator" />,
          },
        }}
      />,
    );

    expect(screen.getByRole("tab", { name: "CI Checks, failing checks" })).toBeDefined();
    expect(screen.getByTestId("ci-indicator")).toBeDefined();
  });
});

const TAB_1 = browserTabIdFixture(1);
const TAB_2 = browserTabIdFixture(2);
const TAB_3 = browserTabIdFixture(3);
const TAB_4 = browserTabIdFixture(4);
const FAVICON = "data:image/png;base64,iVBORw0KGgo=";

const browserTab = (tabId: string, tab: Partial<BrowserTabSummary> | null): ResolvedBrowserTab => ({
  id: `browser:${tabId}`,
  kind: "browser",
  entry: { id: `browser:${tabId}`, kind: "browser", tabId },
  tab: tab === null ? null : createBrowserTabSummaryFixture({ tabId, ...tab }),
});

describe("SessionPanel browser tabs", () => {
  test("fills browser tabs from the browser view and keeps them mounted", () => {
    const page = browserTab(TAB_1, {});
    const other = browserTab(TAB_2, {});
    const views: BrowserTabViewProps[] = [];
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({
          panel: "bottom",
          tabs: [page, other],
          selectedTabId: page.id,
          browserAddressFocus: { tabId: TAB_1, request: 2 },
          browserTabView: (props) => {
            views.push(props);
            return <p>{props.tab.entry.tabId} view</p>;
          },
        })}
      />,
    );

    expect(screen.getByText(`${TAB_1} view`).closest("[hidden]")).toBeNull();
    expect(screen.getByText(`${TAB_2} view`).closest("[hidden]")).not.toBeNull();
    expect(views.find((view) => view.tab === page)).toEqual({
      tab: page,
      isShown: true,
      addressFocusRequest: 2,
    });
    expect(views.find((view) => view.tab === other)).toEqual({
      tab: other,
      isShown: false,
      addressFocusRequest: 0,
    });
  });

  test("does not show the selected browser tab of a closed panel", () => {
    const page = browserTab(TAB_1, {});
    const views: BrowserTabViewProps[] = [];
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({
          panel: "bottom",
          presence: "closed",
          tabs: [page],
          selectedTabId: page.id,
          browserTabView: (props) => {
            views.push(props);
            return <p>browser view</p>;
          },
        })}
      />,
    );

    expect(views.at(-1)?.isShown).toBe(false);
  });

  test("names each browser tab with its page, owner badge, activity, and popup window", () => {
    const dashboard = browserTab(TAB_1, { title: "Dashboard", favicon: FAVICON, shared: true });
    const login = browserTab(TAB_2, {
      title: null,
      url: "http://localhost:5173/login",
      createdBy: "agent",
      agentActive: true,
      prompts: [
        {
          promptId: "prompt-1",
          kind: "dialog",
          type: "alert",
          message: "Saved",
          defaultPrompt: "",
          startedByAgent: true,
        },
      ],
    });
    const blank = browserTab(TAB_3, null);
    const popup = browserTab(TAB_4, {
      title: "Sign in",
      favicon: FAVICON,
      surface: "popup_window",
      openerTabId: TAB_1,
    });
    const tabs = [dashboard, login, blank, popup];
    const view = renderWithConnection(
      <SessionPanel model={createSessionPanelFixture({ tabs, selectedTabId: dashboard.id })} />,
    );

    const tablist = screen.getByRole("tablist", { name: "Right panel tabs" });
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.getAttribute("aria-label")),
    ).toEqual([
      "Dashboard, shared with agents",
      "localhost:5173, agent tab, an agent uses the page, waits for your answer",
      "Blank page",
      "Sign in, open in a popup window",
    ]);
    const dashboardTab = screen.getByRole("tab", { name: "Dashboard, shared with agents" });
    expect(dashboardTab.querySelector("img")?.getAttribute("src")).toBe(FAVICON);
    expect(dashboardTab.textContent).toBe("DashboardShared");
    const loginTab = screen.getByRole("tab", { name: /^localhost:5173/ });
    expect(loginTab.textContent).toBe("localhost:5173Agent");
    expect(
      [...loginTab.querySelectorAll("[data-panel-tab-mark]")].map((mark) =>
        mark.getAttribute("data-panel-tab-mark"),
      ),
    ).toEqual(["agent-active", "prompts"]);
    // A popup window tab shows a window icon, not the page favicon.
    expect(
      screen.getByRole("tab", { name: "Sign in, open in a popup window" }).querySelector("img"),
    ).toBeNull();

    // The selected tab shows its prompt in its content, so its label has no prompt mark.
    view.rerender(
      <SessionPanel model={createSessionPanelFixture({ tabs, selectedTabId: login.id })} />,
    );
    expect(
      screen.getByRole("tab", { name: "localhost:5173, agent tab, an agent uses the page" }),
    ).toBeDefined();
  });

  test("shows the full page URL in the tooltip of a browser tab", async () => {
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({
          tabs: [browserTab(TAB_1, { title: "Dashboard", url: "http://localhost:3000/a/b?c=1" })],
          selectedTabId: `browser:${TAB_1}`,
        })}
      />,
    );

    await act(async () => {
      fireEvent.focus(screen.getByRole("tab", { name: "Dashboard" }));
    });

    expect(screen.getByRole("tooltip").textContent).toBe("Dashboardhttp://localhost:3000/a/b?c=1");
  });

  test("keeps discovery Retry in the launcher before and after the user dismisses the failure", () => {
    const onDismissDiscoveryError = mock(() => {});
    const onRetryDiscovery = mock(() => {});
    const blocked = "Terminal discovery failed. Retry terminal discovery.";
    const panel = (discoveryNotice: string | null) => (
      <SessionPanel
        model={createSessionPanelFixture({
          panel: "bottom",
          tabs: [],
          selectedTabId: null,
          launcher: [
            {
              kind: "terminal",
              disabledReason: blocked,
              recovery: {
                label: "Retry terminal discovery",
                disabled: false,
                onRun: onRetryDiscovery,
              },
            },
          ],
          terminals: createTerminalSessionsFixture({
            discoveryError: "The host did not answer.",
            discoveryNotice,
            startBlockedReason: blocked,
            onDismissDiscoveryError,
            onRetryDiscovery,
          }),
        })}
      />
    );
    const view = renderWithConnection(panel("The host did not answer."));
    expect(screen.getAllByRole("button", { name: "Retry terminal discovery" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss terminal discovery error" }));
    expect(onDismissDiscoveryError).toHaveBeenCalledTimes(1);

    view.rerender(panel(null));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Terminal" }).textContent).toContain(blocked);
    fireEvent.click(screen.getByRole("button", { name: "Retry terminal discovery" }));
    expect(onRetryDiscovery).toHaveBeenCalledTimes(1);
  });

  test("offers a Browser card with its reason when a new browser tab cannot open", () => {
    renderWithConnection(
      <SessionPanel
        model={createSessionPanelFixture({
          tabs: [],
          selectedTabId: null,
          launcher: [{ kind: "browser", disabledReason: "Open OpenDucktor in a window first." }],
        })}
      />,
    );

    const card = screen.getByRole("button", { name: "Browser" });
    expect(card.hasAttribute("disabled")).toBe(true);
    expect(card.textContent).toContain("Open OpenDucktor in a window first.");
  });
});

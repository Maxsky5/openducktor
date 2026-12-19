import { afterEach, describe, expect, test } from "bun:test";
import { CommandPaletteTestContext } from "@/test-utils/command-palette-test-context";
import { act, fireEvent, render as testingLibraryRender } from "@testing-library/react";
import { type ChangeEvent, createElement, type ReactElement, useState } from "react";
import { installPanelLayout, panelFlexPercent } from "@/test-utils/panel-layout";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createSessionPanelFixture,
  createSessionPanelsFixture,
  resolvedFileTab,
} from "@/test-utils/session-panel-fixtures";
import { AgentsPageWorkspace, AgentsPageWorkspacePanes } from "./agents-page-layout";

const matchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = matchMedia;
});

const render = (element: ReactElement) => {
  const result = testingLibraryRender(
    createElement(QueryProvider, null, createElement(CommandPaletteTestContext, null, element)),
  );
  return {
    ...result,
    rerender: (next: ReactElement) =>
      result.rerender(
        createElement(QueryProvider, null, createElement(CommandPaletteTestContext, null, next)),
      ),
  };
};

const FILE_TABS = {
  context: {
    runnerId: null,
    rootPath: null,
    targetBranch: null,
    unavailableReason: "No repository is selected.",
  },
  renderView: () => null,
};

function DraftPreviewHarness(): ReactElement {
  const [contents, setContents] = useState("saved");
  return createElement("textarea", {
    "aria-label": "Draft preview",
    value: contents,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => setContents(event.target.value),
  });
}

describe("AgentsPageWorkspacePanes", () => {
  test("shows the chat pane, which no file view covers", () => {
    const view = render(
      createElement(AgentsPageWorkspacePanes, {
        workflowContent: null,
        chatContent: createElement("div", { "data-testid": "mock-chat" }, "Chat"),
        rightPanelContent: null,
        rightPanel: createSessionPanelFixture({ isVisible: false }),
      }),
    );

    const chatPane = view.getByTestId("agent-studio-chat-pane");
    expect(chatPane.style.visibility).toBe("");
    expect(chatPane.hasAttribute("inert")).toBe(false);
    expect(view.getByTestId("mock-chat")).toBeTruthy();
  });
});

describe("AgentsPageWorkspace bottom panel visibility", () => {
  test("keeps the chat draft mounted across responsive layout changes", () => {
    let isNarrow = false;
    const listeners = new Set<EventListener>();
    const mediaQueryList = {
      get matches() {
        return isNarrow;
      },
      media: "(max-width: 1023px)",
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: (_type: string, listener: EventListener) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: EventListener) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    } satisfies MediaQueryList;
    window.matchMedia = () => mediaQueryList;
    const panelsFor = (isVisible: boolean) =>
      createSessionPanelsFixture({
        bottom: createSessionPanelFixture({
          panel: "bottom",
          tabs: [],
          selectedTabId: null,
          isVisible,
          onHide: () => undefined,
        }),
      });
    const view = render(
      createElement(AgentsPageWorkspace, {
        unavailableTaskId: null,
        headerContent: null,
        workflowContent: null,
        hasSelectedTask: true,
        chatContent: createElement(DraftPreviewHarness),
        fileTabs: FILE_TABS,
        rightPanelContent: null,
        panels: panelsFor(false),
      }),
    );
    const draft = view.getByRole("textbox", { name: "Draft preview" });
    if (!(draft instanceof HTMLTextAreaElement)) {
      throw new TypeError("Expected draft preview to be a textarea.");
    }
    fireEvent.change(draft, { target: { value: "unsaved draft" } });

    isNarrow = true;
    act(() => {
      const event = new Event("change");
      for (const listener of listeners) {
        listener(event);
      }
    });

    expect(view.getByRole("textbox", { name: "Draft preview" })).toBe(draft);
    expect(draft.value).toBe("unsaved draft");
  });

  test("keeps the bottom panel mounted while hiding and reopening it", () => {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    });
    const panelsFor = (isVisible: boolean) =>
      createSessionPanelsFixture({
        bottom: createSessionPanelFixture({
          panel: "bottom",
          tabs: [],
          selectedTabId: null,
          isVisible,
          onHide: () => undefined,
        }),
      });
    const renderWorkspace = (isVisible: boolean) =>
      createElement(AgentsPageWorkspace, {
        unavailableTaskId: null,
        headerContent: null,
        workflowContent: null,
        hasSelectedTask: true,
        chatContent: createElement("div", null, "Chat"),
        fileTabs: FILE_TABS,
        rightPanelContent: null,
        panels: panelsFor(isVisible),
      });
    // The resizable group takes a size change only when its panels have a size, as in a browser.
    const removePanelLayout = installPanelLayout();
    try {
      const view = render(renderWorkspace(false));
      const panel = view.getByLabelText("Open a tab");
      const workspacePanel = view.container.querySelector<HTMLElement>(
        '[id^="agent-studio-workspace-panel-"]',
      );
      const hiddenTerminalPanel = view.container.querySelector<HTMLElement>(
        '[id^="agent-studio-terminal-panel-"]',
      );
      expect(panelFlexPercent(workspacePanel)).toBe(100);
      expect(panelFlexPercent(hiddenTerminalPanel)).toBe(0);
      expect(view.queryByRole("separator", { name: "Resize bottom panel" })).toBeNull();

      view.rerender(renderWorkspace(true));
      const separator = view.getByRole("separator", { name: "Resize bottom panel" });
      expect(panelFlexPercent(workspacePanel)).toBe(72);
      expect(panelFlexPercent(hiddenTerminalPanel)).toBe(28);
      expect(separator.getAttribute("aria-orientation")).toBe("horizontal");
      expect(separator.tabIndex).toBe(0);
      expect(separator.querySelector("svg")).not.toBeNull();
      expect(separator.className).toContain("aria-[orientation=horizontal]:h-px");
      act(() => separator.focus());
      expect(document.activeElement).toBe(separator);

      view.rerender(renderWorkspace(false));
      expect(panelFlexPercent(workspacePanel)).toBe(100);
      expect(panelFlexPercent(hiddenTerminalPanel)).toBe(0);
      expect(view.getByLabelText("Open a tab")).toBe(panel);
      view.rerender(renderWorkspace(true));
      expect(view.getByLabelText("Open a tab")).toBe(panel);
    } finally {
      removePanelLayout();
    }
  });

  test("keeps the chat beside a file tab of the bottom panel at 767px", () => {
    window.matchMedia = (query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    });
    const fileTab = resolvedFileTab({ rootPath: "/repo", relativePath: "README.md" }, false);
    const view = render(
      createElement(AgentsPageWorkspace, {
        unavailableTaskId: null,
        headerContent: null,
        workflowContent: createElement("nav", { "aria-label": "Task workflow" }, "Task workflow"),
        hasSelectedTask: true,
        chatContent: createElement("div", null, "Chat"),
        fileTabs: FILE_TABS,
        rightPanelContent: null,
        panels: createSessionPanelsFixture({
          bottom: createSessionPanelFixture({
            panel: "bottom",
            tabs: [fileTab],
            selectedTabId: fileTab.id,
            isVisible: true,
            onHide: () => undefined,
          }),
        }),
      }),
    );

    expect(view.getByText("Chat").closest("[hidden]")).toBeNull();
    expect(view.getByText("Task workflow").closest("[hidden]")).toBeNull();
  });

  test("fills the page with the bottom panel at 767px and keeps a path back", () => {
    window.matchMedia = (query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    });
    let hideCount = 0;
    const onHide = () => {
      hideCount += 1;
    };
    const panelsFor = (isVisible: boolean) =>
      createSessionPanelsFixture({
        bottom: createSessionPanelFixture({
          panel: "bottom",
          tabs: [],
          selectedTabId: null,
          isVisible,
          onHide: onHide,
        }),
      });
    const view = render(
      createElement(AgentsPageWorkspace, {
        unavailableTaskId: null,
        headerContent: createElement("header", null, "Session toolbar"),
        workflowContent: createElement("nav", { "aria-label": "Task workflow" }, "Task workflow"),
        hasSelectedTask: true,
        chatContent: createElement("div", { "data-testid": "narrow-chat" }, "Chat"),
        fileTabs: FILE_TABS,
        rightPanelContent: null,
        panels: panelsFor(true),
      }),
    );
    expect(view.getByRole("button", { name: "Back to workspace" })).toBeTruthy();
    expect(view.getByText("Session toolbar").closest("[hidden]") === null).toBe(true);
    expect(view.getByText("Session toolbar").closest("[data-panel]")).toBeNull();
    expect(view.getByText("Task workflow").closest("[hidden]")).toBeTruthy();
    expect(view.getByTestId("narrow-chat").closest("[hidden]")).toBeTruthy();
    expect(view.getByLabelText("Open a tab").closest("[hidden]")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Back to workspace" }));
    expect(hideCount).toBe(1);
  });
});

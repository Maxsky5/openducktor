import { expect, mock, spyOn, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { sessionEntryFixture } from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { buildFileSearchResult } from "../agent-chat-test-fixtures";
import { ComposerMenuView } from "./composer-menu-view";
import type { ComposerMenu, ComposerMenuStatus } from "./use-composer-menu";

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const IDLE: ComposerMenuStatus = {
  isVisible: true,
  loading: null,
  loadsLateRows: false,
  errors: [],
  empty: null,
};
const command = (id: string) => ({ id, trigger: id, title: id, hints: [] });

const slashMenu = (
  ids: string[],
  { activeIndex = 0, key = "/", ...status }: Partial<ComposerMenuStatus & ComposerMenu> = {},
): ComposerMenu => ({
  kind: "slash",
  items: ids.map(command),
  key,
  activeIndex,
  status: { ...IDLE, ...status },
});
const referenceMenu = (items: ReferenceMenuItem[]): ComposerMenu => ({
  kind: "reference",
  items,
  key: "@",
  activeIndex: 0,
  status: IDLE,
});
const view = (menu: ComposerMenu, onSelect: (index: number) => void = () => {}) => (
  <ComposerMenuView menu={menu} listboxId="menu" workspaceId="workspace-1" onSelect={onSelect} />
);

test("keeps keyboard navigation visible and preserves manual scrolling on unrelated renders", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `command-${index}`);
  const base = slashMenu(ids);
  const at = (activeIndex: number): ComposerMenu => ({ ...base, activeIndex });
  const rendered = render(<div>{view(at(0))}</div>);
  const ancestor = rendered.container.firstElementChild;
  if (!(ancestor instanceof HTMLElement)) throw new Error("Expected the ancestor of the menu.");
  ancestor.scrollTop = 75;
  const list = screen.getByRole("listbox", { name: "Slash commands" });
  Object.defineProperty(list, "clientHeight", { value: 240 });
  list.getBoundingClientRect = () => new DOMRect(0, 200, 400, 240);
  screen.getAllByRole("option").forEach((row, index) => {
    row.getBoundingClientRect = () => new DOMRect(0, 200 + index * 64 - list.scrollTop, 400, 64);
  });

  list.scrollTop = 384;
  const error = { message: "Catalog refresh failed", retry: null };
  rendered.rerender(<div>{view({ ...base, status: { ...IDLE, errors: [error] } })}</div>);
  expect(screen.getByRole("alert").textContent).toBe("Catalog refresh failed");
  expect(list.scrollTop).toBe(384);
  rendered.rerender(<div>{view(slashMenu(ids))}</div>);
  expect(list.scrollTop).toBe(0);

  rendered.rerender(<div>{view(at(0))}</div>);
  for (const [index, scrollTop] of [
    [1, 0],
    [4, 80],
    [11, 528],
    [0, 0],
    [11, 528],
    [10, 528],
  ] as const) {
    rendered.rerender(<div>{view(at(index))}</div>);
    expect(list.scrollTop).toBe(scrollTop);
    expect(ancestor.scrollTop).toBe(75);
    const selected = screen.getAllByRole("option", { selected: true });
    expect(selected.map(({ id }) => id)).toEqual([`menu-option-${index}`]);
  }
});

test("late rows of an open menu do not change its height", () => {
  const height = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const rows = this.querySelectorAll('[role="option"]').length;
    return new DOMRect(0, 0, 100, Number.parseFloat(this.style.height) || rows * 40);
  });
  try {
    const loading = { loading: "Loading MCP prompts", loadsLateRows: true };
    const { rerender } = render(view(slashMenu(["one"], loading)));
    const list = screen.getByRole("listbox");
    expect(screen.getByRole("status").textContent).toBe("Loading MCP prompts");
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(list.style.height).toBe("");
    rerender(view(slashMenu(["one", "docs:ask"])));
    expect(list.style.height).toBe("40px");
    // A click in the same query, or a catalog refresh, gives a new array.
    rerender(view(slashMenu(["one", "docs:ask"])));
    expect(list.style.height).toBe("40px");
    // Another query shows other rows with the normal height.
    rerender(view(slashMenu(["docs:ask"], { key: "/docs" })));
    expect(list.style.height).toBe("");
  } finally {
    height.mockRestore();
  }
});

test("announces failures and an empty menu outside the listbox, and Retry keeps the editor focused", () => {
  const retry = mock(() => {});
  const { rerender, container } = render(
    view(
      slashMenu(["one"], {
        errors: [
          { message: "Commands unavailable.", retry },
          { message: "Session search failed.", retry: null },
        ],
      }),
    ),
  );
  const listbox = screen.getByRole("listbox");
  const alerts = screen.getAllByRole("alert");
  expect(alerts.map(({ textContent }) => textContent)).toEqual([
    "Commands unavailable.Retry",
    "Session search failed.",
  ]);
  expect(alerts.every((alert) => !listbox.contains(alert))).toBe(true);
  expect(screen.getByRole("option", { name: "/one" })).toBeDefined();
  const button = screen.getByRole("button", { name: "Retry" });
  expect(fireEvent.pointerDown(button, { cancelable: true })).toBe(false);
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledTimes(1);

  rerender(view(slashMenu([], { empty: "No slash commands found." })));
  expect(screen.getByRole("status").textContent).toContain("No slash commands found.");
  rerender(view(slashMenu([], { isVisible: false })));
  expect(container.firstChild).toBeNull();
});

test("groups the sessions of the task above the other rows, and picks a row on pointer down", () => {
  const session = (externalSessionId: string, displayName: string, inCurrentContext: boolean) => {
    const entry: SessionDirectoryEntry = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "task", taskId: "t-1", externalSessionId, role: "spec" },
        displayName,
      ),
      workspaceName: "fairnest",
      roleLabel: "Spec",
      roleSessionNumber: 2,
      inCurrentContext,
    };
    return { kind: "session", id: externalSessionId, entry } as const;
  };
  const sideChat = session("s-3", "Friendly chat", true);
  const parent = sideChat.entry.address;
  sideChat.entry.sideChat = {
    id: "s-3",
    parent,
    parentTitle: "Login · Spec",
    parentShortTitle: "Spec #1",
  };
  const onSelect = mock((_index: number) => {});
  render(
    view(
      referenceMenu([
        session("s-1", "Login · Spec", true),
        sideChat,
        session("s-2", "GitHub login · Spec", false),
        { kind: "subagent", id: "reviewer", subagent: { id: "r", name: "reviewer" } },
        { kind: "file", id: "main", result: buildFileSearchResult() },
      ]),
      onSelect,
    ),
  );
  const listbox = screen.getByRole("listbox", { name: "References" });
  expect(listbox.textContent).toContain("This task");
  expect(listbox.textContent).toContain("Other matches");
  const options = screen.getAllByRole("option");
  expect(options.map(({ textContent }) => textContent)).toEqual([
    expect.stringContaining("Spec #2"),
    expect.stringContaining("Side chat of Spec #1"),
    expect.stringContaining("GitHub login"),
    expect.stringContaining("@reviewer"),
    expect.stringContaining("main.ts"),
  ]);
  // A side chat shows the chat icon, and not the logo of its runtime.
  expect(options[1]?.querySelector('[role="img"]')).toBeNull();
  for (const option of options) fireEvent.pointerDown(option);
  expect(onSelect.mock.calls).toEqual([[0], [1], [2], [3], [4]]);
});

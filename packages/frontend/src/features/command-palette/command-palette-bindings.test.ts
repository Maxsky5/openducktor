import { describe, expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import type { AppPlatform } from "@openducktor/contracts";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  handlePaletteKeyDown,
  mainListEnterHint,
  paletteFooterHints,
  paletteKeyBindings,
} from "./command-palette-bindings";
import type { PaletteEntry } from "./command-palette-groups";
import type { PaletteTaskView, TaskSessionTarget } from "./command-palette-task-model";
import type { PaletteAction, PaletteChat, PaletteTask } from "./command-palette-types";

const workspace = createWorkspaceRecordFixture();
const task: PaletteTask = {
  key: "task:w:odt-1",
  workspace,
  task: createTaskCardFixture({ id: "odt-1", title: "Polish the palette" }),
};
const builderSession: TaskSessionTarget = {
  role: "build",
  identity: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "build-1",
    runtimeKind: "opencode",
    workingDirectory: "/repo",
  },
};
const chat: PaletteChat = {
  key: "chat:w:c-1",
  workspace,
  title: "Release notes",
  session: workspaceSessionRecord("c-1"),
};

const action: PaletteAction = {
  key: "action:settings",
  label: "Open settings",
  workspaceName: null,
  icon: null,
  keywords: [],
  suggested: true,
  disabledReason: null,
  checked: false,
  run: () => {},
};

const taskView = (overrides: Partial<PaletteTaskView> = {}): PaletteTaskView => ({
  open: { kind: "open_session", session: builderSession },
  sessionsNote: null,
  actions: [],
  sessionOptionsByRole: {},
  ...overrides,
});

const keyEvent = (key: string, modifiers: Partial<Record<ModifierKey, boolean>> = {}) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...modifiers,
  preventDefault: mock(() => {}),
});
type ModifierKey = "altKey" | "ctrlKey" | "metaKey" | "shiftKey";

const mainList = ({
  platform = "darwin",
  entry = { kind: "task", item: task },
  caretAtEnd = true,
}: {
  platform?: AppPlatform;
  entry?: PaletteEntry;
  caretAtEnd?: boolean;
} = {}) => {
  const handlers = {
    back: mock(() => {}),
    showActions: mock(() => {}),
    openScope: mock(() => {}),
  };
  const bindings = paletteKeyBindings({
    platform,
    rowListOpen: false,
    query: "polish",
    entry,
    caretAtEnd: () => caretAtEnd,
    ...handlers,
  });
  return { bindings, ...handlers };
};

const hintLabels = (bindings: ReturnType<typeof mainList>["bindings"]) => {
  const { itemHints, paletteHints } = paletteFooterHints({
    bindings,
    rowListOpen: false,
    back: () => {},
    close: () => {},
  });
  return {
    item: itemHints.map((hint) => hint.label),
    palette: paletteHints.map((hint) => hint.label),
  };
};

describe("command palette key bindings", () => {
  test("prevents modified Enter from selecting a row", () => {
    const { bindings } = mainList();
    const enter = keyEvent("Enter", { metaKey: true });
    handlePaletteKeyDown(enter, bindings);
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(hintLabels(bindings)).toEqual({ item: ["Actions"], palette: ["Workspace", "Close"] });
  });

  test("opens the task actions with Tab, and with Right arrow only at the end of the text", () => {
    const atEnd = mainList();
    handlePaletteKeyDown(keyEvent("Tab"), atEnd.bindings);
    handlePaletteKeyDown(keyEvent("ArrowRight"), atEnd.bindings);
    expect(atEnd.showActions).toHaveBeenCalledTimes(2);

    const inText = mainList({ caretAtEnd: false });
    const arrow = keyEvent("ArrowRight");
    handlePaletteKeyDown(arrow, inText.bindings);
    expect(inText.showActions).not.toHaveBeenCalled();
    expect(arrow.preventDefault).not.toHaveBeenCalled();
  });

  test("opens the scope list with Alt+Down, but not with the platform modifier", () => {
    const { bindings, openScope } = mainList();

    handlePaletteKeyDown(keyEvent("ArrowDown", { altKey: true, metaKey: true }), bindings);
    expect(openScope).not.toHaveBeenCalled();

    handlePaletteKeyDown(keyEvent("ArrowDown", { altKey: true }), bindings);
    expect(openScope).toHaveBeenCalledTimes(1);
  });

  test("keeps Tab in the palette on a row without an action list", () => {
    const { bindings, showActions } = mainList({ entry: { kind: "action", item: action } });
    const tab = keyEvent("Tab");

    handlePaletteKeyDown(tab, bindings);

    expect(showActions).not.toHaveBeenCalled();
    expect(tab.preventDefault).toHaveBeenCalled();
    expect(hintLabels(bindings)).toEqual({ item: [], palette: ["Workspace", "Close"] });
  });

  test("opens the chat actions with Tab", () => {
    const chatEntry: PaletteEntry = { kind: "chat", item: chat };
    const { bindings, showActions } = mainList({ entry: chatEntry });

    handlePaletteKeyDown(keyEvent("Tab"), bindings);

    expect(showActions).toHaveBeenCalledWith(chatEntry);
    expect(hintLabels(bindings).item).toEqual(["Actions"]);
  });

  test("returns from a row action list with Backspace only in an empty input", () => {
    const back = mock(() => {});
    const rowList = (query: string) =>
      paletteKeyBindings({
        platform: "darwin",
        rowListOpen: true,
        query,
        back,
        entry: undefined,
        showActions: () => {},
        caretAtEnd: () => true,
        openScope: () => {},
      });

    handlePaletteKeyDown(keyEvent("Backspace"), rowList("edit"));
    expect(back).not.toHaveBeenCalled();
    handlePaletteKeyDown(keyEvent("Backspace"), rowList(""));
    expect(back).toHaveBeenCalledTimes(1);

    const hints = paletteFooterHints({
      bindings: rowList(""),
      rowListOpen: true,
      back,
      close: () => {},
    });
    expect(hints.paletteHints.map((hint) => hint.label)).toEqual(["Back"]);
  });
});

describe("mainListEnterHint", () => {
  const createFromQuery: PaletteAction = { ...action, key: "action:new-task-from-query" };
  const enterLabel = (
    entry: Parameters<typeof mainListEnterHint>[0]["entry"],
    view: PaletteTaskView | null = null,
    highlightedValue = "",
  ): string | null =>
    mainListEnterHint({
      entry,
      taskView: view,
      createFromQuery,
      highlightedValue,
      openTask: () => {},
      openChat: () => {},
      runAction: () => {},
    })?.label ?? null;

  test("names what Enter does on each row", () => {
    expect(enterLabel({ kind: "task", item: task }, taskView())).toBe("Open Builder session");
    expect(enterLabel({ kind: "task", item: task }, taskView({ open: { kind: "details" } }))).toBe(
      "Open details",
    );
    expect(enterLabel({ kind: "chat", item: chat })).toBe("Open session");
    expect(enterLabel({ kind: "action", item: action })).toBe("Run");
    expect(enterLabel(undefined, null, createFromQuery.key)).toBe("Run");
  });

  test("offers no Enter while the saved sessions of a task load", () => {
    expect(enterLabel({ kind: "task", item: task }, taskView({ open: null }))).toBeNull();
    expect(enterLabel(undefined)).toBeNull();
  });
});

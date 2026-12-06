import { describe, expect, test } from "bun:test";
import {
  MAX_TERMINAL_PAGE_TEXT_LENGTH,
  type TerminalPageOutbound,
} from "../../terminal-page-messages";
import type { PageElement } from "./page-runtime";
import { createTerminalChatAction, type TerminalChatSelectionSource } from "./terminal-chat-action";

type FakeButton = PageElement & {
  readonly styles: Map<string, string>;
  readonly attributes: Map<string, string>;
  click(): void;
};

const createFakeButton = (): FakeButton => {
  const styles = new Map<string, string>();
  const attributes = new Map<string, string>();
  let clickHandler: ((event: { preventDefault(): void }) => void) | null = null;

  const button: FakeButton = {
    id: "",
    className: "",
    innerHTML: "",
    textContent: null,
    parentElement: null,
    children: [],
    styles,
    attributes,
    style: {
      setProperty: (name, value) => {
        styles.set(name, value);
      },
      removeProperty: (name) => {
        styles.delete(name);
      },
    },
    closest: () => null,
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => {
      attributes.set(name, value);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    replaceWith: () => {},
    append: () => {},
    cloneNode: () => button,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 32 }),
    // SAFETY: createTerminalChatAction only attaches click, pointer/mouse, and touch listeners; this test double captures click.
    addEventListener: ((type: string, listener: (event: { preventDefault(): void }) => void) => {
      if (type === "click") {
        clickHandler = listener;
      }
    }) as PageElement["addEventListener"],
    click: () => {
      clickHandler?.({ preventDefault: () => {} });
    },
  };

  return button;
};

describe("createTerminalChatAction", () => {
  test("hides during touch gestures, posts one validated excerpt on activation, and fails fast above max length", () => {
    const button = createFakeButton();
    let cleared = 0;
    const posted: Array<Extract<TerminalPageOutbound, { type: "terminal_chat_excerpt" }>> = [];
    const errors: string[] = [];
    let selectionText = "  ERR line 1\nline 2";
    let selectionPosition:
      | { start: { x: number; y: number }; end: { x: number; y: number } }
      | undefined = { start: { x: 0, y: 4 }, end: { x: 6, y: 5 } };

    const source: TerminalChatSelectionSource = {
      hasSelection: () => selectionPosition !== undefined,
      getSelection: () => (selectionPosition !== undefined ? selectionText : ""),
      getSelectionPosition: () => selectionPosition,
    };

    const controller = createTerminalChatAction({
      root: { append: () => {} },
      createButton: () => button,
      getSource: () => source,
      clearSelection: () => {
        cleared += 1;
        selectionText = "";
        selectionPosition = undefined;
      },
      post: (message) => posted.push(message),
      reportError: (message) => errors.push(message),
    });

    // Hidden until configured and selection settles.
    controller.syncSelection(source);
    expect(button.styles.get("display")).toBe("none");

    controller.configure({ key: "chat-1", terminalName: "vitest" });
    controller.syncSelection(source);
    expect(button.styles.get("display")).toBe("inline-flex");
    expect(button.attributes.get("aria-label")).toBe("Add selection from vitest to chat");

    // Touch gesture hides the button until release.
    controller.setTouchGestureActive(true);
    expect(button.styles.get("display")).toBe("none");
    controller.setTouchGestureActive(false);
    expect(button.styles.get("display")).toBe("inline-flex");

    // Label update keeps the active offer valid and updates the captured name.
    controller.configure({ key: "chat-1", terminalName: "build" });
    expect(button.styles.get("display")).toBe("inline-flex");
    button.click();

    expect(cleared).toBe(1);
    expect(posted).toEqual([
      {
        type: "terminal_chat_excerpt",
        key: "chat-1",
        terminalName: "build",
        firstRow: 5,
        lastRow: 6,
        text: "  ERR line 1\nline 2",
      },
    ]);
    expect(button.styles.get("display")).toBe("none");

    // Binding change invalidates any previously offered selection.
    selectionText = "next";
    selectionPosition = { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } };
    controller.syncSelection(source);
    expect(button.styles.get("display")).toBe("inline-flex");
    controller.configure({ key: "chat-2", terminalName: "build" });
    expect(button.styles.get("display")).toBe("none");

    // Oversized selections fail fast via reportError instead of truncating.
    selectionText = "x".repeat(MAX_TERMINAL_PAGE_TEXT_LENGTH + 1);
    controller.syncSelection(source);
    button.click();
    expect(errors).toEqual(["The selected terminal output exceeds the maximum message size."]);
    expect(posted).toHaveLength(1);
  });
});

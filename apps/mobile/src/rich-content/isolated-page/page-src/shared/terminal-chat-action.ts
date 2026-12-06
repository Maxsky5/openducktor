import {
  captureTerminalSelectionExcerpt,
  type TerminalSelectionPosition,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import {
  MAX_TERMINAL_PAGE_TEXT_LENGTH,
  type TerminalChatActionConfig,
  type TerminalPageOutbound,
} from "../../terminal-page-messages";
import type { PageElement } from "./page-runtime";

export type TerminalChatSelectionSource = {
  hasSelection(): boolean;
  getSelection(): string;
  getSelectionPosition(): TerminalSelectionPosition | undefined;
};

export type TerminalChatActionController = {
  configure(nextAction: TerminalChatActionConfig | undefined): void;
  setTouchGestureActive(active: boolean): void;
  invalidate(): void;
  syncSelection(source: TerminalChatSelectionSource | null): void;
};

/**
 * Owns the floating "Add to chat" button inside the isolated terminal WebView page, keeping offer
 * validity, touch-gesture suppression, and single-message excerpt capture out of `terminal.ts`.
 */
export function createTerminalChatAction({
  root,
  createButton,
  getSource,
  clearSelection,
  post,
  reportError,
}: {
  root: { append(...nodes: PageElement[]): void };
  createButton: () => PageElement;
  getSource: () => TerminalChatSelectionSource | null;
  clearSelection: () => void;
  post: (message: Extract<TerminalPageOutbound, { type: "terminal_chat_excerpt" }>) => void;
  reportError: (message: string) => void;
}): TerminalChatActionController {
  let activeConfig: TerminalChatActionConfig | null = null;
  let offeredKey: string | null = null;
  let inTouchGesture = false;

  const button = createButton();
  button.className = "terminal-add-to-chat";
  button.setAttribute("type", "button");
  button.textContent = "Add to chat";
  button.style.setProperty("display", "none");
  root.append(button);

  const renderButton = (): void => {
    if (activeConfig === null || offeredKey !== activeConfig.key) {
      button.style.setProperty("display", "none");
      return;
    }
    button.style.setProperty("display", "inline-flex");
    const label =
      activeConfig.terminalName.trim().length > 0
        ? `Add selection from ${activeConfig.terminalName} to chat`
        : "Add selection to chat";
    button.setAttribute("aria-label", label);
  };

  const invalidate = (): void => {
    offeredKey = null;
    renderButton();
  };

  const syncSelection = (source: TerminalChatSelectionSource | null): void => {
    if (inTouchGesture) return;
    if (
      source !== null &&
      activeConfig !== null &&
      source.hasSelection() &&
      source.getSelection().length > 0 &&
      source.getSelectionPosition() !== undefined
    ) {
      offeredKey = activeConfig.key;
    } else {
      offeredKey = null;
    }
    renderButton();
  };

  const activate = (): void => {
    const source = getSource();
    const action = activeConfig;
    if (source === null || action === null || offeredKey !== action.key || !source.hasSelection()) {
      invalidate();
      return;
    }
    const excerpt = captureTerminalSelectionExcerpt({
      terminalName: action.terminalName,
      text: source.getSelection(),
      position: source.getSelectionPosition(),
      mode: "linear",
    });
    invalidate();
    clearSelection();
    if (excerpt === null) return;
    if (excerpt.text.length > MAX_TERMINAL_PAGE_TEXT_LENGTH) {
      reportError("The selected terminal output exceeds the maximum message size.");
      return;
    }
    post({
      type: "terminal_chat_excerpt",
      key: action.key,
      terminalName: excerpt.terminalName,
      firstRow: excerpt.firstRow,
      lastRow: excerpt.lastRow,
      text: excerpt.text,
    });
  };

  const preserveSelection = (event: { preventDefault(): void; stopPropagation(): void }): void => {
    event.preventDefault();
    event.stopPropagation();
  };

  button.addEventListener("touchstart", preserveSelection, { capture: true, passive: false });
  button.addEventListener("mousedown", preserveSelection, { capture: true });
  button.addEventListener("pointerdown", preserveSelection, { capture: true });
  button.addEventListener(
    "touchend",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      const touch = event.changedTouches[0];
      if (touch === undefined) return;
      const rect = button.getBoundingClientRect();
      const insideButton =
        touch.clientX >= rect.left &&
        touch.clientX <= rect.left + rect.width &&
        touch.clientY >= rect.top &&
        touch.clientY <= rect.top + rect.height;
      if (insideButton) activate();
    },
    { capture: true, passive: false },
  );
  button.addEventListener("click", (event) => {
    event.preventDefault();
    activate();
  });

  return {
    configure: (nextAction) => {
      const previousKey = activeConfig?.key ?? null;
      activeConfig = nextAction ?? null;
      const nextKey = activeConfig?.key ?? null;
      if (nextKey === null || nextKey !== previousKey) {
        offeredKey = null;
      }
      renderButton();
    },
    setTouchGestureActive: (active) => {
      inTouchGesture = active;
      if (active) {
        invalidate();
      } else {
        syncSelection(getSource());
      }
    },
    invalidate,
    syncSelection,
  };
}

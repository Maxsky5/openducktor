import { type FocusEvent, useEffect, useState } from "react";
import { useBrowserRuntime } from "./browser-runtime";

/**
 * The keyboard route of a web runner page. Its iframe lives in the browser layer, outside the tab
 * view, so its slot is the keyboard entry: Tab reaches the slot after the toolbar, and the slot
 * passes the focus into the page. F6 in the page increases `addressFocusRequests`, which moves the
 * focus to the address bar, and F6 in the address bar calls `onFocusPage`.
 */
export const useBrowserPageFocus = (tabId: string, showsPage: boolean) => {
  const { surface, focus } = useBrowserRuntime();
  const [addressFocusRequests, setAddressFocusRequests] = useState(0);
  useEffect(
    () => focus.registerAddressBar(tabId, () => setAddressFocusRequests((count) => count + 1)),
    [focus, tabId],
  );
  const focusPage = () => focus.focusPage(tabId, { fromKeyboard: true });
  const takesFocus = surface === "frame" && showsPage;
  return {
    addressFocusRequests,
    onFocusPage: takesFocus ? focusPage : null,
    /** Moves the focus into the page after the address bar loads a typed address. */
    onAddressLoad: () => focus.focusPage(tabId, { fromKeyboard: false }),
    slotProps: takesFocus
      ? {
          role: "group" as const,
          "aria-label": "Page",
          tabIndex: 0,
          onFocus: (event: FocusEvent<HTMLElement>) => {
            if (event.target === event.currentTarget) focusPage();
          },
        }
      : {},
  };
};

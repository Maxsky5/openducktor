import {
  BROWSER_BLANK_URL,
  type BrowserNavigation,
  type BrowserTabSummary,
} from "@openducktor/contracts";
import type { ReactElement } from "react";
import { BrowserNewTab } from "./browser-new-tab";
import { reportBrowserFailure } from "./browser-page-replacement";
import { useBrowserRuntime } from "./browser-runtime";
import type { BrowserNewTabViewProps } from "./components/browser-new-tab-view";

/** True for a tab with no address, which shows the new tab page in place of a blank page. */
export const showsBrowserNewTab = (tab: BrowserTabSummary): boolean =>
  tab.url === BROWSER_BLANK_URL && !tab.loading && tab.error === null;

/**
 * The new tab page of a tab with no address, or null. A chosen page loads in the tab and takes the
 * keyboard focus, as after Enter in the address bar.
 */
export const useNewTabPage = (
  tab: BrowserTabSummary,
  navigate: (navigation: BrowserNavigation) => Promise<void>,
  choice?: BrowserNewTabViewProps["choice"],
): ReactElement | null => {
  const { focus } = useBrowserRuntime();
  if (!showsBrowserNewTab(tab)) return null;
  const { tabId } = tab;
  return (
    <BrowserNewTab
      tabId={tab.tabId}
      workspaceId={tab.owner.workspaceId}
      choice={choice}
      onOpen={(url) =>
        void navigate({ kind: "address", address: url }).then(
          () => focus.focusPage(tabId, { fromKeyboard: false }),
          reportBrowserFailure("Could not open the page"),
        )
      }
    />
  );
};

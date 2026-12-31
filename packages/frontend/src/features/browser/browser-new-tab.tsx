import {
  BROWSER_BLANK_URL,
  type BrowserNavigation,
  type BrowserTabSummary,
  isBrowserNavigableUrl,
} from "@openducktor/contracts";
import { type ReactElement, useMemo, useSyncExternalStore } from "react";
import { reportBrowserFailure } from "./browser-page-replacement";
import { useBrowserRecentPages } from "./browser-recent-pages";
import { useBrowserRuntime, useBrowserTabs } from "./browser-runtime";
import {
  type BrowserNewTabPage,
  type BrowserNewTabViewProps,
  BrowserNewTabView,
} from "./components/browser-new-tab-view";

/** The pages that other tabs of the workspace show, at most this many. */
const OPEN_PAGES_LIMIT = 8;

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
      tab={tab}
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

/** The new tab page of a tab, with the recent pages and open tabs of its workspace. */
function BrowserNewTab({
  tab,
  onOpen,
  choice,
}: {
  choice?: BrowserNewTabViewProps["choice"];
  tab: BrowserTabSummary;
  onOpen: (url: string) => void;
}): ReactElement {
  const { workspaceId } = tab.owner;
  const recentPages = useBrowserRecentPages();
  const runtime = useBrowserRuntime();
  const recent = useSyncExternalStore(recentPages.subscribe, () =>
    recentPages.read(workspaceId, runtime.own ? undefined : runtime.runnerId),
  );
  const { tabs } = useBrowserTabs();
  const open = useMemo(() => {
    const recentUrls = new Set(recent.map((page) => page.url));
    const pages = new Map<string, BrowserNewTabPage>();
    for (const other of tabs.values()) {
      if (
        other.runnerId !== tab.runnerId ||
        other.tabId === tab.tabId ||
        other.owner.workspaceId !== workspaceId
      )
        continue;
      if (!isBrowserNavigableUrl(other.url) || recentUrls.has(other.url)) continue;
      pages.set(other.url, { url: other.url, title: other.title, favicon: other.favicon });
    }
    return [...pages.values()].slice(0, OPEN_PAGES_LIMIT);
  }, [recent, tab.runnerId, tab.tabId, tabs, workspaceId]);
  return <BrowserNewTabView choice={choice} recent={recent} open={open} onOpen={onOpen} />;
}

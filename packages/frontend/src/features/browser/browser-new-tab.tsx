import { BrowserToolbar } from "./components/browser-toolbar";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import {
  BROWSER_BLANK_URL,
  type BrowserNavigation,
  type BrowserTabSummary,
  isBrowserNavigableUrl,
} from "@openducktor/contracts";
import { type ReactElement, useState, useMemo, useSyncExternalStore } from "react";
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

/** The new tab page of a tab, with the recent pages and open tabs of its workspace. */
function BrowserNewTab({
  tabId,
  workspaceId,
  onOpen,
  choice,
}: {
  choice?: BrowserNewTabViewProps["choice"];
  tabId: string;
  workspaceId: string;
  onOpen: (url: string) => void;
}): ReactElement {
  const recentPages = useBrowserRecentPages();
  const runtime = useBrowserRuntime();
  const recent = useSyncExternalStore(recentPages.subscribe, () =>
    recentPages.read(workspaceId, runtime.surface === "live" ? runtime.runnerId : undefined),
  );
  const { tabs } = useBrowserTabs();
  const open = useMemo(() => {
    const recentUrls = new Set(recent.map((page) => page.url));
    const pages = new Map<string, BrowserNewTabPage>();
    for (const other of tabs.values()) {
      if (
        other.runnerId !== runtime.runnerId ||
        other.tabId === tabId ||
        other.owner.workspaceId !== workspaceId
      )
        continue;
      if (!isBrowserNavigableUrl(other.url) || recentUrls.has(other.url)) continue;
      pages.set(other.url, { url: other.url, title: other.title, favicon: other.favicon });
    }
    return [...pages.values()].slice(0, OPEN_PAGES_LIMIT);
  }, [recent, runtime.runnerId, tabId, tabs, workspaceId]);
  return <BrowserNewTabView choice={choice} recent={recent} open={open} onOpen={onOpen} />;
}

// A blank desktop panel has no runner page until the user chooses one.
export function BrowserLauncher({
  tabId,
  workspaceId,
  addressFocusRequest,
  preview,
  blocked,
  open,
}: {
  tabId: string;
  workspaceId: string;
  addressFocusRequest: number;
  preview: ((url: string) => Promise<void>) | undefined;
  blocked: string | null;
  open(url: string): Promise<void>;
}) {
  const [onDevice, setOnDevice] = useState(true);
  const visit = async (url: string) => {
    if (blocked) throw new Error(blocked);
    const local = onDevice && loopbackLink(url);
    if (local) {
      if (!preview) throw new Error("Reconnect to the runner to open the preview.");
      return preview(local);
    }
    await open(url);
  };
  return (
    <div data-testid="browser-tab-view" className="flex h-full min-h-0 flex-col">
      <BrowserToolbar
        tab={null}
        tools={null}
        addressFocusRequest={addressFocusRequest}
        onFocusPage={null}
        onAddressLoad={() => {}}
        onNavigate={async (navigation) => {
          if (navigation.kind === "address") await visit(navigation.address);
        }}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <BrowserNewTab
          tabId={tabId}
          workspaceId={workspaceId}
          choice={{ onDevice, setOnDevice }}
          onOpen={(url) => void visit(url).catch(reportBrowserFailure("Could not open the page"))}
        />
      </div>
    </div>
  );
}

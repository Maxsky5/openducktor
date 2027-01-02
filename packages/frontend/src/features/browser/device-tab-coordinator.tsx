import { BROWSER_TAB_LIMIT, browserTabOwnerKey } from "@openducktor/contracts";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { useQueries } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { useSessionPanelLayoutStore } from "@/features/session-panels";
import { reportBrowserFailure } from "./browser-page-replacement";
import { useBrowserRecentPages } from "./browser-recent-pages";
import { useBrowserRunners } from "./browser-runtime";
import {
  browserTabPanelOwner,
  panelBrowserTabOwner,
  placeBrowserTab,
} from "./browser-tab-placement";
import { browserNoticeText } from "./components/browser-notice-text";
import { type DeviceTabs, useDeviceTabList } from "./device-tabs";

const reportCloseFailure = reportBrowserFailure("Could not close the browser tab");

/**
 * Does for the device tabs what the host does for its own tabs: it gives each popup a place in the
 * panels, and it closes the tabs of a removed task, a removed session, or an archived session.
 */
export function DeviceTabCoordinator({ deviceTabs }: { deviceTabs: DeviceTabs }) {
  const layoutStore = useSessionPanelLayoutStore();
  const recentPages = useBrowserRecentPages();
  const runtimes = useBrowserRunners();

  useEffect(
    () =>
      deviceTabs.start({
        onPage: (tab) => recentPages.record(tab, false),
        allowsPopup: ({ owner, runnerId }) => {
          const hostTabs = runtimes.get(runnerId)?.store.getSnapshot().tabs.values() ?? [];
          const ownerKey = browserTabOwnerKey(owner);
          const count = [...hostTabs, ...deviceTabs.tabs().values()].filter(
            (tab) => browserTabOwnerKey(tab.owner) === ownerKey,
          ).length;
          if (count < BROWSER_TAB_LIMIT) return true;
          const { title, description } = browserNoticeText({
            kind: "popup_limit",
            limit: BROWSER_TAB_LIMIT,
          });
          toast.warning(title, { description });
          return false;
        },
        onPopup: (tab) =>
          layoutStore.update(browserTabPanelOwner(tab.owner), (layout) =>
            placeBrowserTab(layout, tab),
          ),
      }),
    [deviceTabs, layoutStore, recentPages, runtimes],
  );

  useEffect(
    () =>
      layoutStore.subscribePrunes((owners) => {
        const pruned = new Set(
          owners.map((owner) => browserTabOwnerKey(panelBrowserTabOwner(owner))),
        );
        void deviceTabs
          .closeOwned((owner) => pruned.has(browserTabOwnerKey(owner)))
          .catch(reportCloseFailure);
      }),
    [deviceTabs, layoutStore],
  );

  const archivedSessionIds = useArchivedSessionIds(deviceTabs);
  useEffect(() => {
    const archived = new Set(archivedSessionIds);
    void deviceTabs
      .closeOwned((owner) => owner.kind === "workspace_session" && archived.has(owner.sessionId))
      .catch(reportCloseFailure);
  }, [archivedSessionIds, deviceTabs]);
  return null;
}

/** The archived sessions of the workspaces that have a device tab of a session. */
const useArchivedSessionIds = (deviceTabs: DeviceTabs): readonly string[] => {
  const tabs = useDeviceTabList(deviceTabs);
  const workspaceIds = new Set<string>();
  for (const { owner } of tabs.values()) {
    if (owner.kind === "workspace_session") workspaceIds.add(owner.workspaceId);
  }
  return useQueries({
    queries: [...workspaceIds].map((id) => workspaceSessionListQueryOptions(id, true)),
    combine: sessionIdsOf,
  });
};

const sessionIdsOf = (lists: readonly { data: { id: string }[] | undefined }[]): string[] =>
  lists.flatMap(({ data }) => data?.map(({ id }) => id) ?? []);

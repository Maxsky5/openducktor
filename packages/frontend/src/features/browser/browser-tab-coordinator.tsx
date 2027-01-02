import { workflowCatalogQueryOptions } from "@openducktor/frontend-core/queries/workflows";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { toast } from "sonner";
import { useBrowserAnnotationStore } from "@/features/browser-annotations";
import {
  browserEntryId,
  removePanelEntry,
  type SessionPanelOwner,
  useSessionPanelLayoutStore,
} from "@/features/session-panels";
import { useWorkspacePresence, useWorkspaceState } from "@/state/app-state-provider";
import { useBrowserDevToolsStore } from "./browser-devtools-store";
import { reportBrowserFailure } from "./browser-page-replacement";
import { useBrowserRecentPages } from "./browser-recent-pages";
import { useBrowserRunners, type BrowserRuntime } from "./browser-runtime";
import { useDeviceTabs } from "./device-tabs";
import { browserTabPanelOwner, placeBrowserTab } from "./browser-tab-placement";
import { browserNoticeText } from "./components/browser-notice-text";

/** Runs the browser tab coordinator for the app shell. Renders nothing. */
export function BrowserTabCoordinator() {
  useRecentPagesPruning();
  const runtimes = useBrowserRunners();
  const layoutStore = useSessionPanelLayoutStore();
  const annotationStore = useBrowserAnnotationStore();
  const deviceTabs = useDeviceTabs();
  useEffect(
    () =>
      // The host closes its tabs of a deleted task or an archived chat. Annotations and device tabs are
      // client data.
      layoutStore.subscribePrunes((owners) => {
        for (const panelOwner of owners) {
          const owner = browserOwner(panelOwner);
          annotationStore.getState().removeOwner(owner);
          void deviceTabs
            ?.closeOwner(owner)
            .catch(reportBrowserFailure("Could not close the browser tab"));
        }
      }),
    [annotationStore, deviceTabs, layoutStore],
  );

  const catalog = useQuery(workflowCatalogQueryOptions());
  const roleIds = useMemo(
    () => [
      ...new Set(
        [...(catalog.data?.workflows.values() ?? [])].flatMap(({ definition }) =>
          definition.roles.map(({ id }) => id),
        ),
      ),
    ],
    [catalog.data],
  );

  return (
    <>
      {Array.from(runtimes.values(), (runtime) => (
        <RunnerTabCoordinator key={runtime.runnerId} runtime={runtime} roleIds={roleIds} />
      ))}
    </>
  );
}

/** Forgets the recent pages of removed workspaces, once the workspace lists are current. */
const useRecentPagesPruning = (): void => {
  const recentPages = useBrowserRecentPages();
  const { workspaces, closedWorkspaces } = useWorkspaceState();
  const { workspaceRecordsAreCurrent } = useWorkspacePresence();
  const workspaceIds = useMemo(
    () =>
      workspaceRecordsAreCurrent
        ? new Set([...workspaces, ...closedWorkspaces].map((workspace) => workspace.workspaceId))
        : null,
    [closedWorkspaces, workspaceRecordsAreCurrent, workspaces],
  );
  useEffect(() => {
    if (workspaceIds !== null) recentPages.prune(workspaceIds);
  }, [recentPages, workspaceIds]);
};

/**
 * Keeps the panels of every owner in step with the host tabs, also for owners whose page does not
 * show: a closed tab leaves its panel, a new popup goes after its opener, a new agent tab goes to
 * the end of the right panel, and pruned owners lose their pending annotations. It
 * also records the recent pages and shows tab notices and save failures.
 */
function RunnerTabCoordinator({
  runtime,
  roleIds,
}: {
  runtime: BrowserRuntime;
  roleIds: readonly string[];
}) {
  const layoutStore = useSessionPanelLayoutStore();
  const recentPages = useBrowserRecentPages();

  useEffect(
    () =>
      runtime.store.onChange((change) => {
        if (change.kind === "tab_closed") {
          layoutStore.update(browserTabPanelOwner(change.owner), (layout) =>
            removePanelEntry(layout, browserEntryId(change.tabId)),
          );
          if (runtime.surface === "electron")
            useBrowserDevToolsStore.getState().forget(change.tabId);
          runtime.claimFit.delete(change.tabId);
          return;
        }
        if (change.kind === "tab_added" || change.kind === "tab_updated") {
          layoutStore.update(browserTabPanelOwner(change.tab.owner), (layout) =>
            placeBrowserTab(layout, change.tab, roleIds),
          );
          recentPages.record(change.tab, runtime.surface !== "live");
          return;
        }
        if (change.kind === "tabs_not_saved") {
          toast.error("Could not save the browser tabs", { description: change.message });
          return;
        }
        const text = browserNoticeText(change.notice);
        if (text.tone === "warning") {
          toast.warning(text.title, { description: text.description });
          return;
        }
        toast.info(text.title, { description: text.description });
      }),
    [layoutStore, recentPages, runtime, roleIds],
  );

  useEffect(() => {
    if (runtime.surface !== "electron") return;
    return runtime.channel.subscribe((message) => {
      if (message.type === "protocol_error") {
        toast.error("A browser tab action failed", { description: message.failure.message });
      }
    });
  }, [runtime]);
  return null;
}

/** The browser tab owner of the session panel layout that OpenDucktor pruned. */
const browserOwner = (owner: SessionPanelOwner) =>
  owner.kind === "task"
    ? { kind: "task" as const, workspaceId: owner.workspaceId, taskId: owner.taskId }
    : {
        kind: "workspace_session" as const,
        workspaceId: owner.workspaceId,
        sessionId: owner.sessionId,
      };

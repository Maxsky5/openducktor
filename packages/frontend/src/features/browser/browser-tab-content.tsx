import { LiveTabContent } from "./live-tab-content";
import { type BrowserNavigation, type BrowserTabSummary } from "@openducktor/contracts";
import { type ReactElement, useId } from "react";
import { createPortal } from "react-dom";
import { useBrowserAnnotations } from "@/features/browser-annotations";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import type { BrowserChannel } from "./browser-channel";
import { BrowserPageArea, useDevToolsSize } from "./browser-devtools-dock";
import { useBrowserDevToolsStore } from "./browser-devtools-store";
import type { BrowserFrameControls } from "./browser-frame-display";
import { AnnotationListContent } from "./browser-tab-annotations";
import { useNewTabPage } from "./use-new-tab-page";
import { BrowserPageRegion } from "./browser-page-region";
import { BrowserPickerLayer } from "./browser-picker-layer";
import { frameReplacement, pageReplacement } from "./browser-page-replacement";
import { reportBrowserFailure } from "./report-browser-failure";
import {
  type ElectronBrowserRuntime,
  type FrameBrowserRuntime,
  useBrowserChannelStatus,
  useBrowserEngineState,
  useBrowserOverlayHost,
  useBrowserRuntime,
} from "./browser-runtime";
import { DeviceTabContent } from "./device-tab-content";
import { useDeviceTabs } from "./device-tabs";
import { BrowserSiteMenuContainer } from "./browser-site-menu-container";
import { browserSurfaceKey } from "./browser-surface-registry";
import { BrowserTabPromptBars, BrowserTabPromptOverlays } from "./browser-tab-prompts";
import { BrowserDownloadsMenu } from "./components/browser-downloads-menu";
import { BrowserToolbar, BrowserToolbarPlaceholder } from "./components/browser-toolbar";
import { useBrowserAnchors } from "./use-browser-anchors";
import { useBrowserPicker } from "./use-browser-picker";
import { useBrowserTabPage } from "./use-browser-tab-page";

export type BrowserTabContentProps = {
  tab: BrowserTabSummary | null;
  isShown: boolean;
  addressFocusRequest: number;
};

/**
 * The content of one browser tab in a session panel: toolbar, prompts, the page slot, and in
 * Electron the docked DevTools. A web runner tab shows its page in an iframe of this browser.
 */
export function BrowserTabContent(props: BrowserTabContentProps): ReactElement {
  const runtime = useBrowserRuntime();
  const deviceTabs = useDeviceTabs();
  const { tab } = props;
  // A new tab has no host summary for a moment. The placeholder keeps the toolbar in its place and
  // the page hidden, so the tab does not flash before its first page.
  if (tab === null) return <BrowserTabPlaceholder />;
  if (deviceTabs?.tabs().has(tab.tabId))
    return <DeviceTabContent {...props} tab={tab} deviceTabs={deviceTabs} />;
  if (tab.page === "host" && runtime.surface !== "electron")
    return <LiveTabContent {...props} tab={tab} />;
  return runtime.surface === "electron" ? (
    <ElectronTabContent {...props} tab={tab} runtime={runtime} />
  ) : (
    <FrameTabContent {...props} tab={tab} runtime={runtime.surface === "frame" ? runtime : null} />
  );
}

/** The props of a tab view whose tab the host lists. */
export type ListedTabContentProps = Omit<BrowserTabContentProps, "tab"> & {
  tab: BrowserTabSummary;
};

/** A tab before its host summary: a toolbar with no actions and an empty page. */
function BrowserTabPlaceholder(): ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-tab-view" aria-busy="true">
      <BrowserToolbarPlaceholder />
      <div className="min-h-0 flex-1 bg-card" />
    </div>
  );
}

/** An Electron tab: its native page, prompts, annotations, and DevTools. */
function ElectronTabContent({
  tab,
  isShown,
  addressFocusRequest,
  runtime,
}: ListedTabContentProps & { runtime: ElectronBrowserRuntime }): ReactElement {
  const { channel } = runtime;
  const hostClient = useHostClient();
  const engine = useBrowserEngineState();
  const overlayHost = useBrowserOverlayHost(runtime.overlays, browserSurfaceKey(tab.tabId));
  const { live } = tab;
  const picker = useBrowserPicker(channel, tab.runnerId, tab.tabId, live);
  // A browser tab owner is also the owner of its pending annotations.
  const { ownerKey, annotations } = useBrowserAnnotations(tab.owner);
  const anchors = useBrowserAnchors(channel, tab.tabId, live, tab.url, annotations);

  const navigate = (navigation: BrowserNavigation) =>
    hostClient.browserTabNavigate({ runnerId: tab.runnerId, tabId: tab.tabId, navigation });
  // A saved tab that failed to start tries the start again.
  const reload = () =>
    !tab.live ? runtime.requests.start(tab.tabId) : navigate({ kind: "reload" });
  const newTabPage = useNewTabPage(tab, navigate);
  const replacement = pageReplacement(hostClient, tab, engine, reload) ?? newTabPage;
  const page = useBrowserTabPage({ tabId: tab.tabId, isShown, addressFocusRequest, replacement });
  // The Electron engine has DevTools for each page while it is ready.
  const supportsDevTools = engine?.kind === "ready";
  const devToolsSize = useDevToolsSize(tab.tabId, supportsDevTools);
  const slotId = useId();
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-tab-view">
      <BrowserToolbar
        tab={tab}
        {...page.toolbar}
        onNavigate={navigate}
        tools={{
          supportsDevTools,
          pickerActive: picker.state.active,
          annotationCount: annotations.filter((annotation) => annotation.status === "pending")
            .length,
          annotationsContent:
            ownerKey === null ? null : (
              <AnnotationListContent
                ownerKey={ownerKey}
                annotations={annotations}
                anchors={anchors}
              />
            ),
          siteMenuContent: (
            <BrowserSiteMenuContainer
              runnerId={tab.runnerId}
              workspaceId={tab.owner.workspaceId}
              url={tab.url}
            />
          ),
          downloadsContent: tab.downloads.length > 0 ? <DownloadsContent tab={tab} /> : null,
          onTogglePicker: picker.toggle,
          onSetShared: (shared) =>
            hostClient
              .browserTabSetShared({ runnerId: tab.runnerId, tabId: tab.tabId, shared })
              .then(() => undefined),
          onSetViewport: (viewport) =>
            hostClient
              .browserTabSetViewport({ runnerId: tab.runnerId, tabId: tab.tabId, viewport })
              .then(() => undefined),
          devToolsOpen: devToolsSize !== undefined,
          onToggleDevTools: () => useBrowserDevToolsStore.getState().toggle(tab.tabId),
        }}
      />
      <ChannelFailure channel={channel} />
      <BrowserTabPromptBars tab={tab} bridge={runtime.bridge} />
      <BrowserPageArea
        runnerId={tab.runnerId}
        tabId={tab.tabId}
        devToolsSize={devToolsSize}
        showsDevTools={isShown && live}
        page={
          <BrowserPageRegion
            tab={tab}
            runtime={runtime}
            showsPage={replacement === null}
            slotId={slotId}
          >
            <div
              id={slotId}
              className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
              {...page.slotProps}
            >
              {replacement}
            </div>
          </BrowserPageRegion>
        }
      />
      {overlayHost && replacement === null
        ? // oxlint-disable-next-line architecture/require-page-occluder -- The picker, the comment box, and the dialog prompt mark themselves.
          createPortal(
            <>
              {picker.state.active || picker.state.selection.length > 0 ? (
                <BrowserPickerLayer
                  tab={tab}
                  runtime={runtime}
                  picker={picker}
                  ownerKey={ownerKey}
                  bounds={{ width: overlayHost.clientWidth, height: overlayHost.clientHeight }}
                />
              ) : null}
              <BrowserTabPromptOverlays tab={tab} />
            </>,
            overlayHost,
          )
        : null}
    </div>
  );
}

/**
 * A web runner tab. Its page is an iframe of this browser, so the browser of the user shows the
 * dialogs, permissions, file choosers, and downloads of the page.
 */
function FrameTabContent({
  tab,
  isShown,
  addressFocusRequest,
  runtime,
}: ListedTabContentProps & { runtime: FrameBrowserRuntime | null }): ReactElement {
  const navigate = (navigation: BrowserNavigation) =>
    navigateFrame(runtime?.frameControls.get(tab.tabId), navigation);
  const newTabPage = useNewTabPage(tab, navigate);
  const replacement =
    frameReplacement(tab, runtime?.bridge.frames ?? null, () => navigate({ kind: "reload" })) ??
    newTabPage;
  const page = useBrowserTabPage({ tabId: tab.tabId, isShown, addressFocusRequest, replacement });

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-tab-view">
      <BrowserToolbar tab={tab} {...page.toolbar} onNavigate={navigate} tools={null} />
      <div className="relative min-h-0 flex-1 overflow-hidden" {...page.slotProps}>
        {replacement}
      </div>
    </div>
  );
}

/** Sends a toolbar navigation to the iframe of a web runner tab. */
const navigateFrame = async (
  controls: BrowserFrameControls | undefined,
  navigation: BrowserNavigation,
): Promise<void> => {
  if (controls === undefined) {
    throw new Error("The page is still starting. Try again in a moment.");
  }
  if (navigation.kind === "address") {
    await controls.load(navigation.address);
    return;
  }
  controls.run(navigation.kind);
};

/** The last channel failure while the channel is down. The channel reconnects by itself. */
function ChannelFailure({ channel }: { channel: BrowserChannel }): ReactElement | null {
  const status = useBrowserChannelStatus(channel);
  const failure = status === "connected" ? null : channel.failure();
  if (failure === null) return null;
  return (
    <p role="alert" className="shrink-0 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
      The page connection failed: {failure} OpenDucktor tries again.
    </p>
  );
}

/** The downloads of a tab. A finished download shows in its folder. */
function DownloadsContent({ tab }: { tab: BrowserTabSummary }): ReactElement {
  const hostClient = useHostClient();
  return (
    <BrowserDownloadsMenu
      downloads={tab.downloads}
      onReveal={(downloadId) =>
        void hostClient
          .browserDownloadReveal({ runnerId: tab.runnerId, tabId: tab.tabId, downloadId })
          .catch(reportBrowserFailure("Could not show the download"))
      }
    />
  );
}

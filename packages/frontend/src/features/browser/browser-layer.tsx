import type { RunnerId } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { ElectronPageViewBridge } from "@/lib/shell-bridge";
import { cn } from "@/lib/utils";
import { browserDevToolsUrlQueryOptions } from "@/state/queries/browser";
import { useBrowserDevToolsStore } from "./browser-devtools-store";
import {
  type ElectronBrowserRuntime,
  type FrameBrowserRuntime,
  useBrowserRunners,
  useOptionalBrowserRuntime,
  useBrowserTabs,
} from "./browser-runtime";
import type { BrowserSlot, BrowserSurfaceRegistry } from "./browser-surface-registry";
import { browserSurfaceKey, devToolsSurfaceKey } from "./browser-surface-registry";
import { visiblePageBox } from "./browser-page-geometry";
import { type DeviceTabs, useDeviceTabList, useDeviceTabs } from "./device-tabs";
import { ElectronPageSurface } from "./electron-page-surface";
import { FrameBrowserSurface } from "./frame-surface";
import { useBrowserSurfacePlacement } from "./use-browser-surface-placement";
import { pageIsOccluded, refreshPageOccluders, usePageOccluders } from "./use-page-occluders";
import { DevToolsWebviewSurface } from "./devtools-webview-surface";

/**
 * The page surfaces of all browser tabs, mounted once in the app shell. Panels render only slots,
 * and this layer places each surface over its slot. A page thus survives panel moves, owner
 * switches, and route changes: Electron keeps the native view of each started tab alive, and the
 * web runner keeps the iframe of each user tab mounted.
 */
export function BrowserLayer() {
  const runtime = useOptionalBrowserRuntime();
  const deviceTabs = useDeviceTabs();
  const local = runtime?.surface === "live" ? null : runtime;
  if (!local && !deviceTabs) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-10" data-testid="browser-layer">
      {local?.surface === "electron" ? <ElectronSurfaces runtime={local} /> : null}
      {local?.surface === "frame" ? <FrameSurfaces runtime={local} /> : null}
      {deviceTabs ? <DeviceSurfaces deviceTabs={deviceTabs} /> : null}
    </div>
  );
}

/** The native page view of each dev page of another runner that this computer renders. */
function DeviceSurfaces({ deviceTabs }: { deviceTabs: DeviceTabs }) {
  const tabs = useDeviceTabList(deviceTabs);
  const runtimes = useBrowserRunners();
  return Array.from(tabs.values(), (tab) => {
    const runtime = runtimes.get(tab.runnerId);
    if (!runtime || !tab.live) return null;
    const key = browserSurfaceKey(tab.tabId);
    return (
      <SurfaceFrame key={key} slots={runtime.slots} overlaps={null} surfaceKey={key}>
        {(placement) => (
          <ElectronOccludedPageSurface
            bridge={deviceTabs.view}
            focus={runtime.focus}
            placement={placement}
            pans={deviceTabs.pans}
            tabId={tab.tabId}
            viewport={null}
          />
        )}
      </SurfaceFrame>
    );
  });
}

/** The native page view of each started panel tab, and the docked DevTools that show. */
function ElectronSurfaces({ runtime }: { runtime: ElectronBrowserRuntime }) {
  const { tabs } = useBrowserTabs();
  const { bridge, focus, overlays, pans, slots } = runtime;
  const devToolsDocks = useBrowserDevToolsStore((state) => state.docks);
  const startedPanelTabs = Array.from(tabs.values()).filter(
    (tab) => tab.surface === "panel" && tab.started,
  );
  const devToolsTabs = Object.keys(devToolsDocks).flatMap((tabId) => {
    const tab = tabs.get(tabId);
    return devToolsDocks[tabId]?.open && tab?.live ? [tab] : [];
  });
  return (
    <>
      {startedPanelTabs.map((tab) => {
        const key = browserSurfaceKey(tab.tabId);
        return (
          <SurfaceFrame key={key} slots={slots} overlaps={overlays} surfaceKey={key}>
            {(placement) => (
              <ElectronOccludedPageSurface
                bridge={bridge}
                focus={focus}
                placement={placement}
                pans={pans}
                tabId={tab.tabId}
                viewport={tab.fitSize ?? tab.viewport}
              />
            )}
          </SurfaceFrame>
        );
      })}
      {devToolsTabs.map((tab) => (
        <DevToolsSurface
          key={tab.tabId}
          slots={slots}
          runnerId={tab.runnerId}
          browserTabId={tab.tabId}
        />
      ))}
    </>
  );
}

/**
 * Observes page occluders only while this Electron page surface is visible, so apps with zero
 * visible browser tabs pay no global MutationObserver or rAF cost.
 */
function ElectronOccludedPageSurface({
  bridge,
  focus,
  placement,
  pans,
  tabId,
  viewport,
}: {
  bridge: ElectronPageViewBridge;
  focus: ElectronBrowserRuntime["focus"];
  placement: ReturnType<typeof useBrowserSurfacePlacement>;
  pans: ElectronBrowserRuntime["pans"];
  tabId: string;
  viewport: Parameters<typeof ElectronPageSurface>[0]["viewport"];
}) {
  const occluders = usePageOccluders(placement.visible);
  return (
    <ElectronPageSurface
      bridge={bridge}
      focus={focus}
      // An overlay over the empty part of a slot, beside a small page, leaves the page.
      occluded={
        placement.visible &&
        pageIsOccluded(occluders, visiblePageBox(placement, viewport, pans.zoomFactor()))
      }
      placement={placement}
      pans={pans}
      tabId={tabId}
      viewport={viewport}
    />
  );
}

/**
 * The iframe of each user tab in the web runner. Like a saved tab in Electron, a tab loads its page
 * only after the panels of its owner show the tab. An app on another machine has no frames, so its
 * tabs show why they cannot show pages instead.
 */
function FrameSurfaces({ runtime }: { runtime: FrameBrowserRuntime }) {
  const { tabs } = useBrowserTabs();
  const placed = usePlacedSurfaceKeys(runtime.slots);
  const { frames } = runtime.bridge;
  if (frames === null) return null;
  return Array.from(tabs.values()).map((tab) => {
    const key = browserSurfaceKey(tab.tabId);
    if (tab.page !== "frame" || !placed.has(key)) return null;
    return (
      <SurfaceFrame key={key} slots={runtime.slots} overlaps={null} surfaceKey={key}>
        {() => (
          <FrameBrowserSurface
            frames={frames}
            focus={runtime.focus}
            controls={runtime.frameControls}
            runnerId={tab.runnerId}
            tabId={tab.tabId}
            initialUrl={tab.url}
          />
        )}
      </SurfaceFrame>
    );
  });
}

/** Places one surface over its panel slot. */
function SurfaceFrame({
  slots,
  surfaceKey,
  overlaps,
  children,
}: {
  slots: BrowserSurfaceRegistry<BrowserSlot>;
  surfaceKey: string;
  /** The registry of host overlay elements, or null for a surface that draws no overlays. */
  overlaps: BrowserSurfaceRegistry<HTMLElement> | null;
  children: (placement: ReturnType<typeof useBrowserSurfacePlacement>) => ReactNode;
}) {
  const placement = useBrowserSurfacePlacement(slots, surfaceKey);
  const hidden = !placement.visible;
  // A hidden surface keeps its overlays mounted, so a shown surface must read them again.
  useEffect(() => {
    refreshPageOccluders();
  }, [hidden]);
  const overlayRef = useCallback(
    (element: HTMLElement | null) => {
      if (element === null || overlaps === null) return;
      return overlaps.register(surfaceKey, element);
    },
    [overlaps, surfaceKey],
  );
  return (
    <div
      className={cn(
        "absolute overflow-hidden",
        hidden ? "pointer-events-none invisible" : "pointer-events-auto",
      )}
      data-browser-surface={surfaceKey}
      style={{
        left: placement.left,
        top: placement.top,
        width: placement.width,
        height: placement.height,
      }}
    >
      {children(placement)}
      {overlaps ? (
        <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-10" />
      ) : null}
    </div>
  );
}

function DevToolsSurface({
  slots,
  runnerId,
  browserTabId,
}: {
  slots: BrowserSurfaceRegistry<BrowserSlot>;
  runnerId: RunnerId;
  browserTabId: string;
}) {
  const { data: frontendUrl } = useQuery(browserDevToolsUrlQueryOptions(runnerId, browserTabId));
  return (
    <SurfaceFrame slots={slots} surfaceKey={devToolsSurfaceKey(browserTabId)} overlaps={null}>
      {() =>
        frontendUrl === undefined ? null : <DevToolsWebviewSurface frontendUrl={frontendUrl} />
      }
    </SurfaceFrame>
  );
}

/** The surface keys that a panel slot held at least once. A page stays after its slot goes. */
const usePlacedSurfaceKeys = (slots: BrowserSurfaceRegistry<BrowserSlot>): ReadonlySet<string> => {
  const [placed, setPlaced] = useState<ReadonlySet<string>>(() => new Set(slots.keys()));
  useEffect(() => {
    const update = (): void =>
      setPlaced((current) => {
        const added = slots.keys().filter((key) => !current.has(key));
        return added.length === 0 ? current : new Set([...current, ...added]);
      });
    update();
    return slots.subscribe(update);
  }, [slots]);
  return placed;
};

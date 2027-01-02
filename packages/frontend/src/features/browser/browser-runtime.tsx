import {
  runnerBrowserTabs,
  browserUnavailable,
} from "@openducktor/frontend-core/browser/browser-view";
import type {
  BrowserEngineState,
  BrowserTabOwner,
  RunnerId,
  RunnerSummary,
} from "@openducktor/contracts";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { NewWorkspaceSessionDraftStore } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";
import {
  type BrowserBridge,
  type ElectronBrowserBridge,
  type FrameBrowserBridge,
} from "@/lib/shell-bridge";
import { useShellPlatform } from "@/lib/shell-platform";
import { embeddedRunner } from "@openducktor/frontend-core/connection/runner-selection";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { type BrowserChannel, createBrowserChannel } from "./browser-channel";
import { type BrowserTabRequests, createBrowserTabRequests } from "./browser-tab-requests";
import {
  type BrowserSlot,
  type BrowserSurfaceRegistry,
  createBrowserSurfaceRegistry,
} from "./browser-surface-registry";
import {
  type BrowserTabsSnapshot,
  type BrowserTabsStore,
} from "@openducktor/frontend-core/browser/browser-tabs-store";
import { type BrowserClosingTabs, createBrowserClosingTabs } from "./browser-closing-tabs";
import { type BrowserOpeningTabs, createBrowserOpeningTabs } from "./browser-opening-tabs";
import { type BrowserFocusRegistry, createBrowserFocusRegistry } from "./browser-focus-registry";
import type { BrowserFrameControls } from "./browser-frame-display";
import { useBrowserRecentPages } from "./browser-recent-pages";
import { createDeviceTabs, DeviceTabsContext } from "./device-tabs";
import { type BrowserPagePans, createBrowserPagePans } from "./browser-page-pans";

type BrowserRuntimeBase = {
  readonly runnerId: string;
  readonly claimFit: Set<string>;
  readonly store: BrowserTabsStore;
  readonly slots: BrowserSurfaceRegistry<BrowserSlot>;
  readonly focus: BrowserFocusRegistry;
  readonly requests: BrowserTabRequests;
  /** The tabs that this client closes now. All views share them. */
  readonly closingTabs: BrowserClosingTabs;
  /** The tabs that this client opens now and the host has not listed yet. All views share them. */
  readonly openingTabs: BrowserOpeningTabs;
};

/** Electron: each tab page is a native view, with the browser channel and host overlays. */
export type ElectronBrowserRuntime = BrowserRuntimeBase & {
  readonly surface: "electron";
  readonly bridge: ElectronBrowserBridge;
  readonly channel: BrowserChannel;
  /** The overlay element of each surface, above the native page, for host prompts. */
  readonly overlays: BrowserSurfaceRegistry<HTMLElement>;
  /** The pan of each page that this window shows. */
  readonly pans: BrowserPagePans;
};

/** The web runner: each user tab page is an iframe of this browser. */
export type FrameBrowserRuntime = BrowserRuntimeBase & {
  readonly surface: "frame";
  readonly bridge: FrameBrowserBridge;
  /** The iframe controls of the frame tabs, by tab ID. */
  readonly frameControls: BrowserSurfaceRegistry<BrowserFrameControls>;
};

type LiveBrowserRuntime = BrowserRuntimeBase & { readonly surface: "live" };
export type BrowserRuntime = ElectronBrowserRuntime | FrameBrowserRuntime | LiveBrowserRuntime;

/** The owner is a session draft, whose session has no saved record on the host yet. */
const isSessionDraftOwner = (
  drafts: Pick<NewWorkspaceSessionDraftStore, "hasDraft">,
  owner: BrowserTabOwner,
): boolean =>
  owner.kind === "workspace_session" && drafts.hasDraft(owner.workspaceId, owner.sessionId);

const BrowserRuntimeContext = createContext<BrowserRuntime | null>(null);

export function BrowserRuntimeScope({
  runtime,
  children,
}: {
  runtime: BrowserRuntime;
  children: ReactNode;
}) {
  return (
    <BrowserRuntimeContext.Provider value={runtime}>{children}</BrowserRuntimeContext.Provider>
  );
}

const BrowserRunners = createContext<ReadonlyMap<string, BrowserRuntime>>(new Map());
export const useBrowserRunners = () => useContext(BrowserRunners);

const createBrowserRuntime = (
  host: HostConnection,
  bridge: BrowserBridge,
  runnerId: RunnerId,
  own: boolean,
  draftFlag: (owner: BrowserTabOwner | undefined) => { draft?: true },
): BrowserRuntime => {
  const hostClient = host.client;
  const hostPage = own && bridge.surface === "electron";
  const store = runnerBrowserTabs(
    host,
    runnerId,
    own,
    own && bridge.surface === "frame" && !!bridge.frames,
  );
  const claimFit = new Set<string>();
  const base: BrowserRuntimeBase = {
    store,
    runnerId,
    claimFit,
    slots: createBrowserSurfaceRegistry<BrowserSlot>(),
    focus: createBrowserFocusRegistry(),
    requests: createBrowserTabRequests(store, {
      hostPage,
      open: async ({ owner, tabId, address }) => {
        if (!own) claimFit.add(tabId);
        try {
          await hostClient.browserTabOpen({
            runnerId,
            owner,
            tabId,
            address,
            ...(!own && { page: "host" }),
            ...draftFlag(owner),
          });
        } catch (error) {
          claimFit.delete(tabId);
          throw error;
        }
      },
      start: async (tabId) => {
        const owner = store.getSnapshot().tabs.get(tabId)?.owner;
        await hostClient.browserTabStart({ runnerId, tabId, ...draftFlag(owner) });
      },
      close: async (tabId) => hostClient.browserTabClose({ runnerId, tabId }),
    }),
    closingTabs: createBrowserClosingTabs(store),
    openingTabs: createBrowserOpeningTabs(store),
  };
  if (!own) return { ...base, surface: "live" };
  return bridge.surface === "electron"
    ? {
        ...base,
        surface: "electron",
        bridge,
        channel: createBrowserChannel(bridge),
        overlays: createBrowserSurfaceRegistry<HTMLElement>(),
        pans: createBrowserPagePans(bridge),
      }
    : {
        ...base,
        surface: "frame",
        bridge,
        frameControls: createBrowserSurfaceRegistry<BrowserFrameControls>(),
      };
};

function useForwardCleanup(data: ReturnType<typeof useRunners>["data"]) {
  const { portForwards, forwardServer } = useShellPlatform();
  const previous = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data || !portForwards) return;
    const active = new Set(
      data.runners.filter((r) => r.status !== "revoked").map((r) => r.runnerId),
    );
    for (const id of previous.current ?? [])
      if (!active.has(id)) {
        void portForwards
          .forgetRunner(forwardServer ?? "local", id)
          .catch(() => console.error("Could not stop the runner forwards."));
      }
    previous.current = active;
  }, [portForwards, forwardServer, data]);
}

/** Owns the browser tab state and the browser channel for the whole app shell. */
export function BrowserRuntimeProvider({ children }: { children: ReactNode }) {
  const { host, drafts } = useClientConnection();
  const { browser, devicePages } = useShellPlatform();
  const { data } = useRunners();
  const recentPages = useBrowserRecentPages();
  const deviceTabs = useMemo(
    () => (devicePages ? createDeviceTabs(devicePages) : null),
    [devicePages],
  );
  useEffect(
    () => deviceTabs?.start((tab) => recentPages.record(tab, false)),
    [deviceTabs, recentPages],
  );
  useForwardCleanup(data);
  const registry = useMemo(() => {
    const runtimes = new Map<string, BrowserRuntime>();
    const draftFlag = (owner?: BrowserTabOwner): { draft?: true } =>
      owner && isSessionDraftOwner(drafts.newWorkspaceSessions, owner) ? { draft: true } : {};
    return {
      get({ runnerId, kind }: RunnerSummary) {
        const own = kind === "embedded" && (browser.surface === "electron" || !!browser.frames);
        const known = runtimes.get(runnerId);
        if (known && known.surface === (own ? browser.surface : "live")) return known;
        const runtime = createBrowserRuntime(host, browser, runnerId, own, draftFlag);
        runtimes.set(runnerId, runtime);
        return runtime;
      },
      retain(active: ReadonlyMap<string, BrowserRuntime>) {
        for (const id of runtimes.keys()) if (!active.has(id)) runtimes.delete(id);
      },
    };
  }, [host, browser, drafts.newWorkspaceSessions]);
  const cache = useMemo(
    () => new Map((data?.runners ?? []).map((runner) => [runner.runnerId, registry.get(runner)])),
    [registry, data],
  );
  useEffect(() => registry.retain(cache), [registry, cache]);
  const embedded = embeddedRunner(data);
  const local = embedded && cache.get(embedded.runnerId);
  return (
    <BrowserRunners.Provider value={cache}>
      {data?.runners.map((runner) => (
        <RunnerSync key={runner.runnerId} runtime={cache.get(runner.runnerId)!} runner={runner} />
      ))}
      <BrowserRuntimeContext.Provider value={local ?? null}>
        <DeviceTabsContext.Provider value={deviceTabs}>{children}</DeviceTabsContext.Provider>
      </BrowserRuntimeContext.Provider>
    </BrowserRunners.Provider>
  );
}

function RunnerSync({ runtime, runner }: { runtime: BrowserRuntime; runner: RunnerSummary }) {
  const { host } = useClientConnection();
  const online =
    runner.status === "online" && (runtime.surface !== "live" || !browserUnavailable(host, runner));
  useEffect(() => {
    if (!online) return;
    void runtime.store.start();
    if (runtime.surface === "electron") void runtime.channel.connect();
    const stopPans = runtime.surface === "electron" ? runtime.pans.start() : null;
    return () => {
      runtime.store.stop();
      stopPans?.();
      if (runtime.surface === "electron") void runtime.channel.stop();
    };
  }, [runtime, online, runner.instanceId]);
  return null;
}

export const useOptionalBrowserRuntime = () => useContext(BrowserRuntimeContext);
export const useBrowserRuntime = (): BrowserRuntime => {
  const runtime = useContext(BrowserRuntimeContext);
  if (runtime === null) {
    throw new Error("Browser tabs need BrowserRuntimeProvider in the app shell.");
  }
  return runtime;
};

const emptySnapshot: BrowserTabsSnapshot = {
  status: "loading",
  engine: null,
  error: null,
  tabs: new Map(),
};
const loadingTabs = () => emptySnapshot;
const subscribeNone = () => () => {};

export const useBrowserTabs = (): BrowserTabsSnapshot => {
  const runtime = useOptionalBrowserRuntime();
  return useSyncExternalStore(
    runtime?.store.subscribe ?? subscribeNone,
    runtime?.store.getSnapshot ?? loadingTabs,
  );
};

export const useBrowserEngineState = (): BrowserEngineState | null => useBrowserTabs().engine;

/** The state of the browser channel of an Electron window. */
export const useBrowserChannelStatus = (channel: Pick<BrowserChannel, "onStatus" | "status">) =>
  useSyncExternalStore(channel.onStatus, channel.status);

/** The overlay element of a surface frame, for prompts and the comment box above the page. */
export const useBrowserOverlayHost = (
  overlays: BrowserSurfaceRegistry<HTMLElement>,
  key: string,
): HTMLElement | null => useSyncExternalStore(overlays.subscribe, () => overlays.get(key) ?? null);

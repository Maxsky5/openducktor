import type { BrowserEngineState, BrowserTabOwner, RunnerId } from "@openducktor/contracts";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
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
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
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
  createBrowserTabsStore,
} from "@openducktor/frontend-core/browser/browser-tabs-store";
import { type BrowserClosingTabs, createBrowserClosingTabs } from "./browser-closing-tabs";
import { type BrowserOpeningTabs, createBrowserOpeningTabs } from "./browser-opening-tabs";
import { type BrowserFocusRegistry, createBrowserFocusRegistry } from "./browser-focus-registry";
import type { BrowserFrameControls } from "./browser-frame-display";
import { type BrowserPagePans, createBrowserPagePans } from "./browser-page-pans";

type BrowserRuntimeBase = {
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

export type BrowserRuntime = ElectronBrowserRuntime | FrameBrowserRuntime;

/** The owner is a session draft, whose session has no saved record on the host yet. */
const isSessionDraftOwner = (
  drafts: Pick<NewWorkspaceSessionDraftStore, "hasDraft">,
  owner: BrowserTabOwner,
): boolean =>
  owner.kind === "workspace_session" && drafts.hasDraft(owner.workspaceId, owner.sessionId);

const BrowserRuntimeContext = createContext<BrowserRuntime | null>(null);

/**
 * The browser engine runs on the machine of the host, so every tab command goes to its embedded
 * runner. `loadRunnerId` gives that runner.
 */
const createBrowserRuntime = (
  host: HostConnection,
  bridge: BrowserBridge,
  loadRunnerId: () => Promise<RunnerId>,
  draftFlag: (owner: BrowserTabOwner | undefined) => { draft?: true },
): BrowserRuntime => {
  const hostClient = host.client;
  const hostPage = bridge.surface === "electron";
  // Electron shows host pages. The web runner shows its frame pages: its user tabs. Its agent tabs
  // run in a browser on the host that the user does not watch.
  const store = createBrowserTabsStore({
    shows: (tab) => tab.page === (hostPage ? "host" : "frame"),
    readTabs: async () => (await hostClient.browserTabsList(await loadRunnerId())).tabs,
    readEngine: async () => hostClient.browserStateRead(await loadRunnerId()),
    subscribe: (listener) => host.subscribeBrowserTabEvents(listener),
  });
  const base: BrowserRuntimeBase = {
    store,
    slots: createBrowserSurfaceRegistry<BrowserSlot>(),
    focus: createBrowserFocusRegistry(),
    requests: createBrowserTabRequests(store, {
      hostPage,
      open: async ({ owner, tabId, address }) => {
        const runnerId = await loadRunnerId();
        await hostClient.browserTabOpen({ runnerId, owner, tabId, address, ...draftFlag(owner) });
      },
      start: async (tabId) => {
        const runnerId = await loadRunnerId();
        const owner = store.getSnapshot().tabs.get(tabId)?.owner;
        await hostClient.browserTabStart({ runnerId, tabId, ...draftFlag(owner) });
      },
      close: async (tabId) => hostClient.browserTabClose({ runnerId: await loadRunnerId(), tabId }),
    }),
    closingTabs: createBrowserClosingTabs(store),
    openingTabs: createBrowserOpeningTabs(store),
  };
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

/** Owns the browser tab state and the browser channel for the whole app shell. */
export function BrowserRuntimeProvider({ children }: { children: ReactNode }) {
  const { host, queryClient, drafts } = useClientConnection();
  const { browser } = useShellPlatform();
  const [runtime] = useState(() =>
    createBrowserRuntime(
      host,
      browser,
      async () => {
        const local = embeddedRunner(await queryClient.ensureQueryData(runnersListQueryOptions()));
        if (local?.status !== "online")
          throw new Error("Browser tabs need the host computer, which is not ready. Try again.");
        return local.runnerId;
      },
      (owner) =>
        owner && isSessionDraftOwner(drafts.newWorkspaceSessions, owner) ? { draft: true } : {},
    ),
  );
  useEffect(() => {
    if (runtime.surface === "frame" && !runtime.bridge.frames) return;
    void runtime.store.start();
    if (runtime.surface === "electron") void runtime.channel.connect();
    const stopPans = runtime.surface === "electron" ? runtime.pans.start() : null;
    return () => {
      runtime.store.stop();
      stopPans?.();
      if (runtime.surface === "electron") void runtime.channel.stop();
    };
  }, [runtime]);
  return (
    <BrowserRuntimeContext.Provider value={runtime}>{children}</BrowserRuntimeContext.Provider>
  );
}

export const useBrowserRuntime = (): BrowserRuntime => {
  const runtime = useContext(BrowserRuntimeContext);
  if (runtime === null) {
    throw new Error("Browser tabs need BrowserRuntimeProvider in the app shell.");
  }
  return runtime;
};

export const useBrowserTabs = (): BrowserTabsSnapshot => {
  const { store } = useBrowserRuntime();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
};

export const useBrowserEngineState = (): BrowserEngineState | null => useBrowserTabs().engine;

/** The state of the browser channel of an Electron window. */
export const useBrowserChannelStatus = (channel: BrowserChannel) =>
  useSyncExternalStore(channel.onStatus, channel.status);

/** The overlay element of a surface frame, for prompts and the comment box above the page. */
export const useBrowserOverlayHost = (
  overlays: BrowserSurfaceRegistry<HTMLElement>,
  key: string,
): HTMLElement | null => {
  useSyncExternalStore(overlays.subscribe, overlays.version);
  return overlays.get(key) ?? null;
};

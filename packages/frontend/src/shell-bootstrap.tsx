import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createClientQueryClient } from "@openducktor/frontend-core/connection/client-query-client";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { App } from "./App";
import { AppCrashShell } from "./components/errors/app-crash-shell";
import { applyThemeToDocument } from "./components/layout/theme-dom";
import { readSystemAppearance, resolveThemePreference } from "./components/layout/theme-preference";
import { watchClientPage } from "./lib/client-page";
import { createShellConnection, releaseShellConnection } from "./lib/shell-connection";
import type { ShellBridge } from "./lib/shell-bridge";
import { ShellPlatformContext } from "./lib/shell-platform";
import type { OpenDucktorShellBootstrapOptions } from "./shell-bootstrap-workflow";
import { dismissOpenDucktorStartupSplash } from "./startup-splash/runtime";
import { RemoteAccessProvider } from "./state/remote-access-provider";
import { HostConnectionProvider } from "./components/layout/host-connection";
import { HostConnectionPage } from "./components/layout/host-connection-page";
import { HostPicker } from "./components/layout/host-picker";
import {
  hostLocation,
  readHostTarget,
  sameHostTarget,
  saveHostTarget,
  type HostSelection,
  type HostTarget,
} from "./lib/host-location";
import { RemoteConnectionError, isRemotePairingFailure } from "@openducktor/host-client/remote";
import { parseRemoteHostEndpoint } from "@openducktor/frontend-core/recovery/remote-host-endpoint";

const THEME_PRELOAD_ERROR_MESSAGE = "Failed to load the theme before app bootstrap.";
const DEFAULT_ROUTER_MODE = "browser";

export type { OpenDucktorShellBootstrapOptions };

type ShellRouterMode = NonNullable<OpenDucktorShellBootstrapOptions["routerMode"]>;

const kanbanLocationForRouter = (routerMode: ShellRouterMode): string =>
  routerMode === "hash" ? "#/kanban" : "/kanban";

const StartupSplashLifecycle = (): null => {
  useEffect(() => {
    dismissOpenDucktorStartupSplash();
  }, []);

  return null;
};

export async function bootstrapOpenDucktorShell(
  options: OpenDucktorShellBootstrapOptions,
): Promise<void> {
  const { hosts } = options;
  await options.prepare?.();
  const element = document.getElementById("root");
  if (!element) {
    throw new Error(
      'OpenDucktor bootstrap root element "#root" was not found. Ensure the shell HTML contains the root element.',
    );
  }
  const root = createRoot(element);
  const location = new URL(window.location.href);
  const localAvailable = hosts.localHost !== null;
  let target: HostTarget;
  let error: string | undefined;
  try {
    target = readHostTarget(location, localAvailable, hosts.defaultEndpoint);
  } catch (cause) {
    target = { kind: "picker" };
    error = cause instanceof Error ? cause.message : String(cause);
  }
  let leavePage: () => Promise<void>;
  let saveDrafts = (): Promise<void> => Promise.resolve();
  const watchPage = (bridge?: ShellBridge) =>
    watchClientPage(bridge, () => {
      try {
        return !sameHostTarget(
          target,
          readHostTarget(location, localAvailable, hosts.defaultEndpoint),
        );
      } catch {
        // Startup shows the saved-host error. A cached document must return through that check.
        return true;
      }
    });
  const move = async (next: HostTarget) => {
    // A local draft that cannot be saved keeps this page, so the user sees why and keeps the draft.
    await saveDrafts();
    if (target.kind === "local") await local?.portForwards?.setServerAccess("local", null);
    saveHostTarget(next, location.protocol);
    const url = hostLocation(location, next);
    // The release unmounts the app first. A release failure leaves no view to keep, so the reload
    // still runs.
    await leavePage().catch((cause: unknown) => {
      console.error("Could not release the host client.", cause);
    });
    window.history.replaceState(null, "", url);
    if (hosts.navigate) await hosts.navigate();
    else window.location.reload();
  };
  const selection: HostSelection = {
    target,
    localHost: hosts.localHost,
    confirm: async (endpoint, pairingCode) => {
      const remote = parseRemoteHostEndpoint(endpoint, {
        requireHttps: location.protocol === "https:",
      });
      await hosts.confirmRemoteAccess(remote, pairingCode);
      return remote;
    },
    select: async (endpoint) => {
      if (endpoint === null && !localAvailable) throw new Error("This client has no local host.");
      await move(
        endpoint === null
          ? { kind: "local" }
          : {
              kind: "remote",
              endpoint: parseRemoteHostEndpoint(endpoint, {
                requireHttps: location.protocol === "https:",
              }),
            },
      );
    },
    disconnect: () => move({ kind: "picker" }),
  };
  applyThemeToDocument(resolveThemePreference("system", readSystemAppearance()));
  if (target.kind === "picker") {
    leavePage = watchPage();
    root.render(
      <StrictMode>
        <StartupSplashLifecycle />
        <HostConnectionPage
          title="Connect to a host"
          description="Open your host's workspaces and agents in this browser."
        >
          <HostPicker selection={selection} error={error} />
        </HostConnectionPage>
      </StrictMode>,
    );
    return;
  }
  const queryClient = createClientQueryClient();
  const local = localAvailable ? options.createShellBridge(queryClient) : undefined;
  let bridge: ShellBridge | undefined;
  if (target.kind === "local") bridge = local;
  else {
    bridge = hosts.createRemoteBridge(target.endpoint, local, queryClient);
    if (local) {
      bridge = {
        ...bridge,
        appUpdates: local.appUpdates,
        ...(local.remoteAccess && { remoteAccess: local.remoteAccess }),
        openExternalUrl: local.openExternalUrl,
        ...(local.editorClipboard && { editorClipboard: local.editorClipboard }),
        getArtifactPreviewEnvironment: local.getArtifactPreviewEnvironment,
      };
    }
  }
  if (!bridge) throw new Error("The local host connection is unavailable.");
  if (local && bridge.notifications !== local.notifications) local.notifications.dispose();
  const connection = createShellConnection(bridge, queryClient, target);
  leavePage = watchPage({
    ...bridge,
    // The release unmounts the app, then clears the client state, then closes the transport.
    dispose: () => releaseShellConnection(connection, () => root.unmount()),
  });
  // A remote host keeps its drafts in page memory, and the reload clears them. So only a local
  // draft can stop a host change.
  if (target.kind === "local") saveDrafts = () => connection.saveDrafts();
  const { client } = bridge;
  // A lost host fails these reads at once, because only the rendered app can show it.
  const preload = { networkMode: "always", retry: false } as const;
  const settings = { ...settingsSnapshotQueryOptions(), ...preload };
  const loadTheme = async () => {
    try {
      const theme =
        target.kind === "local"
          ? await client.getTheme()
          : (await queryClient.fetchQuery(settings)).theme;
      applyThemeToDocument(resolveThemePreference(theme, readSystemAppearance()));
    } catch (cause) {
      if (!(cause instanceof RemoteConnectionError && isRemotePairingFailure(cause.failure.code)))
        console.error(THEME_PRELOAD_ERROR_MESSAGE, cause);
    }
  };
  if (target.kind === "local") {
    // The settings can wait for a slow runner, so only the theme holds the first render.
    void queryClient.prefetchQuery(settings);
    const theme = loadTheme();
    // The runtime status and the model lists wait for the runners. The workspaces load after the
    // task stream opens, because a stream that opens later reads every task list a second time.
    void queryClient.prefetchQuery({ ...runnersListQueryOptions(), ...preload });
    await theme;
  } else void loadTheme();
  const mode = target.kind === "remote" ? "hash" : (options.routerMode ?? DEFAULT_ROUTER_MODE);
  root.render(
    <StrictMode>
      <StartupSplashLifecycle />
      <AppCrashShell kanbanLocation={kanbanLocationForRouter(mode)}>
        <ClientConnectionProvider connection={connection}>
          <ShellPlatformContext value={bridge}>
            <RemoteAccessProvider bridge={bridge.remoteAccess}>
              <HostConnectionProvider selection={selection} connection={bridge.remoteConnection}>
                <App routerMode={mode} />
              </HostConnectionProvider>
            </RemoteAccessProvider>
          </ShellPlatformContext>
        </ClientConnectionProvider>
      </AppCrashShell>
    </StrictMode>,
  );
}

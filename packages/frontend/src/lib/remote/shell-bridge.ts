import {
  confirmRemoteAccess,
  createRemoteHostConnection,
} from "@openducktor/frontend-core/recovery/remote-host-connection";
import { createRemoteTerminalBridge } from "@openducktor/frontend-core/terminals/remote-terminal-bridge";
import {
  remoteError,
  type RemoteHostClient,
  type RemoteTransport,
} from "@openducktor/host-client/remote";
import { browserRemoteAuthorizationStore } from "./authorization-store";
import { mediaPreviewUrl, type RemoteClientKind } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { createDisabledAppUpdateBridge, type ShellBridge } from "../shell-bridge";
import { browserArtifactPreviewEnvironment } from "../artifact-preview-environment";
import { getAppVersion } from "../app-version";
import { openExternalBrowserUrl } from "../open-external-browser-url";
import { createBrowserRemoteTransport } from "./transport";

/** Confirms that a browser or desktop client can use a host, and pairs it when a code is given. */
export const confirmBrowserRemoteAccess = (
  clientKind: RemoteClientKind,
  endpoint: string,
  pairingCode: string | undefined,
): Promise<void> => {
  const version = getAppVersion();
  if (!version) throw new Error("The client app version is missing. Rebuild the client.");
  return confirmRemoteAccess({
    clientKind,
    endpoint,
    version,
    pairingCode,
    transport: createBrowserRemoteTransport(),
    authorizationStore: browserRemoteAuthorizationStore,
  });
};

/** Creates the browser shell of a remote host. The frontend core owns the connection recovery. */
export const createRemoteShellBridge = ({
  endpoint,
  version,
  transport,
  notifications,
  queryClient,
  clientKind = "browser",
}: {
  endpoint: string;
  version: string;
  transport: RemoteTransport;
  notifications: ShellBridge["notifications"];
  queryClient: QueryClient;
  clientKind?: RemoteClientKind;
}): ShellBridge => {
  const connection = createRemoteHostConnection({
    endpoint,
    version,
    transport,
    queryClient,
    authorizationStore: browserRemoteAuthorizationStore,
    clientKind,
  });
  const { remote, waitForAdmission, subscribeRecovery: _subscribeRecovery, ...host } = connection;
  return {
    ...host,
    getArtifactPreviewEnvironment: async () =>
      browserArtifactPreviewEnvironment(window.location.origin),
    remoteConnection: remote,
    dispose: () => remote.disconnect(),
    setActive: (active) => remote.setActive(active),
    capabilities: { canOpenExternalUrls: true, canPreviewLocalAttachments: true },
    notifications,
    appUpdates: createDisabledAppUpdateBridge({
      status: "disabled",
      currentVersion: version,
      disabledCode: "unsupported_web_runner",
      disabledReason: "Use the local shell to install app updates.",
    }),
    openExternalUrl: openExternalBrowserUrl,
    resolveMediaSource: async (streamId) => ({
      src: mediaPreviewUrl(endpoint, streamId),
      crossOrigin: "anonymous",
    }),
    resolveTaskAssetSource: async (context, signal) => {
      await waitForAdmission(signal);
      return { kind: "blob", blob: resourceBlob(await remote.readTaskAsset(context, signal)) };
    },
    resolveLocalAttachmentPreview: async (input, signal) => {
      await waitForAdmission(signal);
      return {
        kind: "blob",
        blob: resourceBlob(await remote.readStagedPreview(input, signal)),
      };
    },
    // The pages of browser tabs load on the host machine, so a remote client cannot show them.
    browser: { surface: "frame", frames: null },
    terminals: createRemoteTerminalBridge(connection),
  };
};

const resourceBlob = (
  resource: Awaited<ReturnType<RemoteHostClient["readStagedPreview"]>>,
): Blob => {
  const type = resource.headers["content-type"];
  if (!type)
    throw remoteError(
      "invalid_protocol",
      "The resource response has no media type.",
      "Check the host and proxy response headers, then retry.",
    );
  return new Blob([resource.bytes], { type });
};

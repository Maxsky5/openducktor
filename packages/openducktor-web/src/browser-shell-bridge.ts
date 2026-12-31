import { portForwardBridge } from "@openducktor/contracts";
import { getBrowserAuthTokenEffect } from "./browser-config";
import { APP_TOKEN_HEADER } from "./local-host-transport";
import { MEDIA_PREVIEW_PATH } from "@openducktor/contracts";
import { createBrowserRemoteAccessBridge } from "./browser-remote-access-bridge";
import { browserArtifactPreviewEnvironment } from "@openducktor/frontend/lib/artifact-preview-environment";
import { getAppVersion } from "@openducktor/frontend/lib/app-version";
import { openExternalBrowserUrl } from "@openducktor/frontend/lib/open-external-browser-url";
import {
  createDisabledAppUpdateBridge,
  type ShellBridge,
} from "@openducktor/frontend/lib/shell-bridge";
import { Effect } from "effect";
import { getBrowserBackendUrlEffect } from "./browser-config";
import {
  runWebBoundary,
  type WebError,
  WebValidationError,
} from "@openducktor/remote-host/effect/web-errors";
import {
  buildLocalAttachmentPreviewUrl,
  buildTaskAssetUrl,
  ensureLocalHostSessionDedupedEffect,
  localHostConnection,
} from "./local-host-transport";
import { createBrowserTabBridge } from "./browser-tabs/browser-tab-bridge";
import { createBrowserTerminalBridge } from "./terminals/browser-terminal-transport";
import { createBrowserNotificationBridge } from "./browser-notification-bridge";

const resolveLocalAttachmentPreviewSrcEffect = (input: {
  runnerId: string;
  path: string;
}): Effect.Effect<string, WebError> =>
  Effect.gen(function* () {
    yield* ensureLocalHostSessionDedupedEffect();
    return buildLocalAttachmentPreviewUrl(yield* getBrowserBackendUrlEffect(), input);
  });

export const createBrowserShellBridge = (): ShellBridge => {
  const currentVersion = getAppVersion();
  if (!currentVersion) {
    throw new WebValidationError({
      message: "OpenDucktor web build version is missing.",
      field: "VITE_ODT_APP_VERSION",
    });
  }
  const { observeRemoteAccess, ...hostConnection } = localHostConnection;

  return {
    ...hostConnection,
    getArtifactPreviewEnvironment: () =>
      Promise.resolve(browserArtifactPreviewEnvironment(window.location.origin)),
    remoteAccess: createBrowserRemoteAccessBridge(observeRemoteAccess),
    appUpdates: createDisabledAppUpdateBridge({
      status: "disabled",
      currentVersion,
      disabledCode: "unsupported_web_runner",
      disabledReason: "The browser runner does not install updates in OpenDucktor.",
    }),
    capabilities: {
      canOpenExternalUrls: true,
      canPreviewLocalAttachments: true,
    },
    notifications: createBrowserNotificationBridge(),
    openExternalUrl: openExternalBrowserUrl,
    resolveMediaSource: async (streamId) => ({
      src: (await runWebBoundary(getBrowserBackendUrlEffect())) + MEDIA_PREVIEW_PATH + streamId,
      crossOrigin: "use-credentials",
    }),
    resolveLocalAttachmentPreview: async (input, signal) => {
      signal.throwIfAborted();
      const src = await runWebBoundary(resolveLocalAttachmentPreviewSrcEffect(input));
      signal.throwIfAborted();
      return { kind: "url", src };
    },
    resolveTaskAssetSource: (context, signal) =>
      runWebBoundary(
        Effect.gen(function* () {
          signal.throwIfAborted();
          yield* ensureLocalHostSessionDedupedEffect();
          signal.throwIfAborted();
          return {
            kind: "url" as const,
            src: buildTaskAssetUrl(yield* getBrowserBackendUrlEffect(), context),
          };
        }),
      ),
    terminals: createBrowserTerminalBridge(),
    browser: createBrowserTabBridge(),
    portForwards: portForwardBridge(async (command) => {
      const base = await runWebBoundary(getBrowserBackendUrlEffect());
      const token = await runWebBoundary(getBrowserAuthTokenEffect());
      const response = await fetch(base.replace(/\/$/, "") + "/browser/forward", {
        method: "POST",
        headers: { [APP_TOKEN_HEADER]: token, "content-type": "application/json" },
        body: JSON.stringify(command),
        redirect: "error",
        keepalive: command.type === "access" && !command.access,
      });
      if (!response.ok)
        throw new Error("Cannot configure the port forward. Check the local web runner.");
      return response.json();
    }),
  };
};

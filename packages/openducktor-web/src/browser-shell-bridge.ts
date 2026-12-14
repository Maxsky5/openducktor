import { MEDIA_PREVIEW_PATH } from "@openducktor/contracts";
import { createBrowserRemoteAccessBridge } from "./browser-remote-access-bridge";
import type { HostClient } from "@openducktor/host-client";
import { browserArtifactPreviewEnvironment } from "@openducktor/frontend/lib/artifact-preview-environment";
import { getAppVersion } from "@openducktor/frontend/lib/app-version";
import {
  createDisabledAppUpdateBridge,
  type ShellBridge,
} from "@openducktor/frontend/lib/shell-bridge";
import { Effect } from "effect";
import type { QueryClient } from "@tanstack/react-query";
import { loadEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { getBrowserBackendUrlEffect } from "./browser-config";
import { validateExternalBrowserUrlEffect } from "./browser-url-validation";
import {
  errorMessage,
  isWebError,
  runWebBoundary,
  WebDependencyError,
  type WebDependencyErrorDetails,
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

const openExternalUrlEffect = (url: string): Effect.Effect<void, WebError> =>
  Effect.gen(function* () {
    const validatedUrl = yield* validateExternalBrowserUrlEffect(url);
    yield* Effect.try({
      try: () => window.open(validatedUrl, "_blank", "noopener,noreferrer"),
      catch: (cause) =>
        new WebDependencyError({
          dependency: "browser-window",
          operation: "open-external-url",
          message: errorMessage(cause),
          cause,
          details: { url: validatedUrl },
        }),
    });
  });

const hostCallError =
  (fields: { operation: string; details?: WebDependencyErrorDetails }) => (cause: unknown) =>
    isWebError(cause)
      ? cause
      : new WebDependencyError({
          dependency: "local-web-host",
          message: errorMessage(cause),
          cause,
          ...fields,
        });

const resolveLocalAttachmentPreviewSrcEffect = (
  client: HostClient,
  queryClient: QueryClient,
  path: string,
): Effect.Effect<string, WebError> =>
  Effect.gen(function* () {
    // Local attachments are files of the computer that runs this page, so its runner reads them.
    const runnerId = yield* Effect.tryPromise({
      try: () => loadEmbeddedRunnerId(queryClient),
      catch: hostCallError({ operation: "list-runners" }),
    });
    const resolvedPath = yield* Effect.tryPromise({
      try: () => client.workspaceResolveLocalAttachmentPath({ runnerId, path }),
      catch: hostCallError({ operation: "resolve-local-attachment-path", details: { path } }),
    });
    yield* ensureLocalHostSessionDedupedEffect();
    return buildLocalAttachmentPreviewUrl(yield* getBrowserBackendUrlEffect(), resolvedPath.path);
  });

export const createBrowserShellBridge = (queryClient: QueryClient): ShellBridge => {
  const currentVersion = getAppVersion();
  if (!currentVersion) {
    throw new WebValidationError({
      message: "OpenDucktor web build version is missing.",
      field: "VITE_ODT_APP_VERSION",
    });
  }
  const { observeRemoteAccess, ...hostConnection } = localHostConnection;
  const { client } = hostConnection;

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
    openExternalUrl: (url) => runWebBoundary(openExternalUrlEffect(url)),
    resolveMediaSource: async (streamId) => ({
      src: (await runWebBoundary(getBrowserBackendUrlEffect())) + MEDIA_PREVIEW_PATH + streamId,
      crossOrigin: "use-credentials",
    }),
    resolveLocalAttachmentPreview: async (path, signal) => {
      signal.throwIfAborted();
      const src = await runWebBoundary(
        resolveLocalAttachmentPreviewSrcEffect(client, queryClient, path),
      );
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
  };
};

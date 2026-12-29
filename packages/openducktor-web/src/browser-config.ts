import { formatHost } from "@openducktor/contracts";
import { Effect } from "effect";
import { runWebSyncBoundary, WebValidationError } from "@openducktor/remote-host/effect/web-errors";
import {
  isLoopbackHost,
  LOOPBACK_HOSTS,
  parseHttpOriginEffect,
  portOfHttpOrigin,
} from "@openducktor/remote-host/http-origin";

export type BrowserRuntimeConfig = {
  mode?: "local" | "remote" | undefined;
  backendUrl?: string;
  appToken?: string | undefined;
};

let browserRuntimeConfig: BrowserRuntimeConfig | undefined;

export const configureBrowserRuntimeConfig = (config: BrowserRuntimeConfig): void => {
  browserRuntimeConfig = config;
};

const OPAQUE_BROWSER_ORIGIN = "null";

const isUsableBrowserOrigin = (origin: string | undefined): origin is string =>
  origin !== undefined && origin.length > 0 && origin !== OPAQUE_BROWSER_ORIGIN;

const readBrowserLocationOrigin = (): string | undefined => {
  if (globalThis.window === undefined) {
    return undefined;
  }

  const origin = window.location.origin;
  return isUsableBrowserOrigin(origin) ? origin : undefined;
};

const requireConfiguredValueEffect = (
  configured: string | undefined,
  description: string,
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    const value = configured?.trim();
    if (!value) {
      return yield* new WebValidationError({
        message: `OpenDucktor web is missing ${description}. Start the app through @openducktor/web.`,
      });
    }

    return value;
  });

const originWithPath = (url: URL): string => {
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/u, "");
  return `${url.origin}${path}`;
};

const isHttpLoopbackOrigin = (url: URL): boolean =>
  url.protocol === "http:" && isLoopbackHost(url.hostname);

const alignBackendOriginWithBrowserOriginEffect = (
  backendOrigin: URL,
  browserOrigin?: string,
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    if (!isUsableBrowserOrigin(browserOrigin)) {
      return originWithPath(backendOrigin);
    }

    const frontendOrigin = yield* Effect.try({
      try: () => new URL(browserOrigin),
      catch: (cause) =>
        new WebValidationError({
          message: "OpenDucktor web browser origin is invalid.",
          cause,
          details: { browserOrigin },
        }),
    });

    if (!isHttpLoopbackOrigin(frontendOrigin) || !isHttpLoopbackOrigin(backendOrigin)) {
      return originWithPath(backendOrigin);
    }

    if (frontendOrigin.hostname === backendOrigin.hostname) {
      return originWithPath(backendOrigin);
    }
    if (!LOOPBACK_HOSTS.has(frontendOrigin.hostname)) {
      return yield* new WebValidationError({
        message: `OpenDucktor web cannot use ${frontendOrigin.hostname} in place of the configured backend hostname. Open the launcher URL or configure --external-url with the desired browser origin.`,
        details: { browserOrigin, rawUrl: backendOrigin.href },
      });
    }

    const alignedUrl = new URL(
      `${frontendOrigin.protocol}//${formatHost(frontendOrigin.hostname)}:${portOfHttpOrigin(
        backendOrigin,
      )}${backendOrigin.pathname}`,
    );
    return originWithPath(alignedUrl);
  });

export const getBrowserBackendUrlEffect = (
  browserOrigin: string | undefined = readBrowserLocationOrigin(),
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    const rawUrl = yield* requireConfiguredValueEffect(
      browserRuntimeConfig?.backendUrl,
      "the local web host URL",
    );
    const backendOrigin = yield* parseHttpOriginEffect(rawUrl, undefined, {
      allowPath: true,
      remediation: "Start the app through @openducktor/web.",
    });
    return yield* alignBackendOriginWithBrowserOriginEffect(backendOrigin, browserOrigin);
  });

export const getBrowserBackendUrl = (
  browserOrigin: string | undefined = readBrowserLocationOrigin(),
): string => runWebSyncBoundary(getBrowserBackendUrlEffect(browserOrigin));

export const getBrowserAuthTokenEffect = (): Effect.Effect<string, WebValidationError> =>
  requireConfiguredValueEffect(browserRuntimeConfig?.appToken, "the local web host app token");

export const getBrowserAuthToken = (): string => runWebSyncBoundary(getBrowserAuthTokenEffect());

export const isRemoteBrowserMode = (): boolean => browserRuntimeConfig?.mode === "remote";

import { isLoopbackHost, LOOPBACK_HOSTS } from "@openducktor/contracts";
import { Effect } from "effect";
import { WebValidationError } from "./effect/web-errors";

export const LOCALHOST = "127.0.0.1";

const invalidHostError = (raw: string, flag: string): WebValidationError =>
  new WebValidationError({
    message: `Invalid ${flag} value: ${raw}. Expected a hostname or IP address without a scheme, port, or path.`,
    field: flag,
    details: { raw },
  });

export const parseHostEffect = (
  raw: string,
  flag: string,
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    const hostname = raw.trim();
    if (hostname.includes(":") && !hostname.startsWith("[")) {
      return yield* invalidHostError(raw, flag);
    }
    const parsed = yield* Effect.try({
      try: () => new URL(`http://${hostname}`),
      catch: () => invalidHostError(raw, flag),
    });
    if (parsed.href !== `http://${parsed.hostname}/`) {
      return yield* invalidHostError(raw, flag);
    }
    return parsed.hostname;
  });

export { isLoopbackHost, LOOPBACK_HOSTS };

const stripTrailingDot = (host: string): string => host.replace(/\.$/u, "");

export { formatHost } from "@openducktor/contracts";

export const isIpLiteral = (host: string): boolean =>
  host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/u.test(host);

export const portOfHttpOrigin = (url: URL): string =>
  url.port || (url.protocol === "https:" ? "443" : "80");

export const isRemoteExternalOrigin = (externalUrl: string | undefined): boolean =>
  externalUrl !== undefined && !isLoopbackHost(new URL(externalUrl).hostname);

export const allowedHostnamesFor = (options: {
  bindHost: string;
  externalUrl: string | undefined;
}): ReadonlySet<string> => {
  const hostnames = new Set<string>(LOOPBACK_HOSTS);
  if (options.externalUrl !== undefined) {
    hostnames.add(stripTrailingDot(new URL(options.externalUrl).hostname));
  }
  hostnames.add(stripTrailingDot(options.bindHost));
  return hostnames;
};

export const isRequestHostAllowed = (request: Request, hostnames: ReadonlySet<string>): boolean => {
  const requestHost = request.headers.get("host");
  if (!requestHost) {
    return false;
  }
  try {
    return hostnames.has(stripTrailingDot(new URL(`http://${requestHost}`).hostname));
  } catch {
    return false;
  }
};

export const parseHttpOriginEffect = (
  rawUrl: string,
  originDescription = "OpenDucktor web backend URL",
  options: { allowPath?: boolean; field?: string; remediation?: string } = {},
): Effect.Effect<URL, WebValidationError> =>
  Effect.gen(function* () {
    const refuse = (reason: string, cause?: unknown) =>
      new WebValidationError({
        message: `${originDescription} ${reason}`,
        details: { rawUrl },
        ...(options.field !== undefined && { field: options.field }),
        ...(cause !== undefined && { cause }),
      });
    const parsed = yield* Effect.try({
      try: () => new URL(rawUrl),
      catch: (cause) =>
        refuse(
          options.remediation === undefined ? "is invalid." : `is invalid. ${options.remediation}`,
          cause,
        ),
    });

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return yield* refuse("must use http or https.");
    }
    if (!options.allowPath && parsed.pathname !== "/") {
      return yield* refuse("must not include a path.");
    }
    if (parsed.search || parsed.hash) {
      return yield* refuse("must not include a query string or fragment.");
    }
    if (parsed.username || parsed.password) {
      return yield* refuse("must not include credentials.");
    }
    if (parsed.port === "0") {
      return yield* refuse("must not use port 0.");
    }

    if (
      parsed.hostname === "0.0.0.0" ||
      parsed.hostname === "[::]" ||
      parsed.hostname === "[::ffff:0:0]"
    ) {
      return yield* refuse(
        "must not use a wildcard address. Use the real IP address or DNS name that browsers will reach; use wildcard addresses only for --host.",
      );
    }
    return parsed;
  });

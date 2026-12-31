import { createServer as createPortReservation } from "node:net";
import type { ServerOptions as ViteServerOptions } from "vite";
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { OPENDUCKTOR_DEV_INSTANCE_ENV } from "@openducktor/contracts";
import { checkStartupSettingsEffect, type OpenDucktorConfigDirScope } from "@openducktor/host";
import { Effect } from "effect";
import { isClosedTerminalError } from "./closed-terminal";
import { listenOnTcpPort } from "@openducktor/remote-host/listen-on-tcp-port";
import {
  causeToWebBoundaryError,
  combineWebErrors,
  errorMessage,
  runWebBoundary,
  toWebOperationError,
  WebDependencyError,
  webDependencyFailure,
  type WebError,
  WebResourceError,
  WebValidationError,
} from "@openducktor/remote-host/effect/web-errors";
import { createWebLauncherLifecycle, type WebLauncherLifecycle } from "./launcher-lifecycle";
import {
  buildBackendUrl,
  buildBrowserBackendUrl,
  buildBrowserRuntimeConfigJson,
  buildFrontendDisplayUrls,
  buildFrontendUrl,
  closeFrontendServerEffect,
  closeViteFrontendServer,
  type FrontendServer,
  keepProcessAliveDuringEffect,
  readinessHostForBind,
  stopLauncherServicesEffect,
  waitForBackendEffect,
} from "./launcher-support";
import {
  isIpLiteral,
  isLoopbackHost,
  isRemoteExternalOrigin,
  LOCALHOST,
  parseHttpOriginEffect,
  portOfHttpOrigin,
} from "@openducktor/remote-host/http-origin";
import { type WebLogger, writeWebLogEffect } from "./logger";
import { RUNTIME_CONFIG_PATH } from "./runtime-config";
import { startStaticFrontendServerEffect } from "./static-frontend-server";
import {
  startTypescriptHostBackendEffect,
  type TypescriptHostBackend,
  type TypescriptHostBackendOptions,
} from "./typescript-host-backend";

const READINESS_TIMEOUT_MS = 60_000;

type CommonLauncherOptions = {
  noSandbox?: boolean;
  packageRoot: string;
  frontendPort: number;
  backendPort: number;
  host?: string;
  externalUrl?: string;
  basePath?: string;
  remoteEndpoint?: string;
  remotePort?: number;
};

export type LauncherOptions = CommonLauncherOptions &
  (
    | {
        developmentInstanceId: string;
        workspaceMode: true;
        workspaceRoot: string;
      }
    | {
        developmentInstanceId?: never;
        workspaceMode: false;
        workspaceRoot?: never;
      }
  );

export const resolveWebConfigDirScope = (workspaceMode: boolean): OpenDucktorConfigDirScope =>
  workspaceMode ? "dev" : "production";

type CommonWebLauncherHostBackendOptions = Omit<
  TypescriptHostBackendOptions,
  "configDirScope" | "mcpBridgeDiscoveryMode" | "processEnv"
>;

type WebLauncherDiscoverySelection =
  | { developmentInstanceId: string; workspaceMode: true }
  | { developmentInstanceId?: never; workspaceMode: false };

export type WebLauncherHostBackendOptions = CommonWebLauncherHostBackendOptions &
  WebLauncherDiscoverySelection;

const buildWebLauncherBaseEnv = (options: WebLauncherDiscoverySelection): NodeJS.ProcessEnv =>
  options.workspaceMode
    ? { ...process.env, [OPENDUCKTOR_DEV_INSTANCE_ENV]: options.developmentInstanceId }
    : { ...process.env };

export const startWebLauncherHostBackendEffect = ({
  developmentInstanceId,
  workspaceMode,
  ...hostOptions
}: WebLauncherHostBackendOptions) => {
  const selection: WebLauncherDiscoverySelection = workspaceMode
    ? { developmentInstanceId, workspaceMode: true }
    : { workspaceMode: false };
  return startTypescriptHostBackendEffect({
    ...hostOptions,
    configDirScope: resolveWebConfigDirScope(workspaceMode),
    mcpBridgeDiscoveryMode: workspaceMode ? "development" : "production",
    processEnv: buildWebLauncherBaseEnv(selection),
  });
};

type StartedFrontendServer = FrontendServer & {
  port: number;
};

const logFrontendAvailability = (
  port: number,
  backendUrl: string,
  developmentInstanceId: string | undefined,
  externalUrl: string | undefined,
  bindHost: string,
  logger: WebLogger,
): Effect.Effect<void, WebError> =>
  Effect.gen(function* () {
    yield* writeWebLogEffect(logger, "success", "OpenDucktor web is ready:");
    for (const { kind, url } of buildFrontendDisplayUrls(port, bindHost, externalUrl)) {
      const label = kind === "local" ? "Local:   " : "Network: ";
      yield* writeWebLogEffect(logger, "success", `  ➜  ${label}${url}`);
    }
    yield* writeWebLogEffect(logger, "success", `  ➜  Backend: ${backendUrl}`);
    if (developmentInstanceId) {
      yield* writeWebLogEffect(logger, "success", `  ➜  Instance: ${developmentInstanceId}`);
    }
    if (isRemoteExternalOrigin(externalUrl)) {
      yield* writeWebLogEffect(
        logger,
        "info",
        "OpenDucktor web is reachable outside this machine. Restrict access with proxy access controls, a firewall, or a Tailscale ACL before using it.",
      );
    }
  });

export const writeRuntimeConfigResponse = (
  runtimeConfig: Promise<string>,
  response: {
    end(body: string): void;
    setHeader(name: string, value: string): void;
    statusCode: number;
  },
  reportFailure: (cause: unknown) => void,
): Promise<void> => {
  response.setHeader("cache-control", "no-store");
  return runtimeConfig
    .then((body) => {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(body);
    })
    .catch(reportFailure);
};

const flushOutput = (output: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve, reject) =>
    output.write("", (error) =>
      error && !isClosedTerminalError(error) ? reject(error) : resolve(),
    ),
  );

const flushProcessOutput = async (): Promise<void> => {
  await Promise.all([flushOutput(process.stdout), flushOutput(process.stderr)]);
};

type WebSignalProcessBoundary = {
  exit(exitCode: number): void;
  flush(): Promise<void>;
  reportFailure(cause: unknown): void;
};

const defaultWebSignalProcessBoundary: WebSignalProcessBoundary = {
  exit: (exitCode) => process.exit(exitCode),
  flush: flushProcessOutput,
  reportFailure: (cause) => {
    console.error(`OpenDucktor web fatal boundary: ${errorMessage(cause)}`);
  },
};

const stopLauncherForSignalEffect = (
  signal: NodeJS.Signals,
  logger: WebLogger,
  stop: Effect.Effect<void, WebError>,
): Effect.Effect<void, WebError> =>
  Effect.gen(function* () {
    const signalLogExit = yield* Effect.exit(
      writeWebLogEffect(logger, "info", `Stopping OpenDucktor web after ${signal}...`),
    );
    const stopExit = yield* Effect.exit(stop);
    const failures: WebError[] = [];
    if (stopExit._tag === "Failure") {
      failures.push(causeToWebBoundaryError(stopExit.cause));
    }
    if (signalLogExit._tag === "Failure") {
      failures.push(causeToWebBoundaryError(signalLogExit.cause));
    }
    const failure = combineWebErrors(
      "web.launcher.signal-shutdown",
      failures.map(errorMessage).join("\n"),
      failures,
    );
    if (failure) {
      return yield* failure;
    }
  });

export const runWebSignalShutdown = async ({
  awaitDuplicateTerminationLog = async () => false,
  boundary = defaultWebSignalProcessBoundary,
  closeDuplicateTerminationLogAdmission = () => {},
  exitCode,
  logger,
  signal,
  stop,
}: {
  awaitDuplicateTerminationLog?: () => Promise<boolean>;
  boundary?: WebSignalProcessBoundary;
  closeDuplicateTerminationLogAdmission?: () => void;
  exitCode: number;
  logger: WebLogger;
  signal: NodeJS.Signals;
  stop: Effect.Effect<void, WebError>;
}): Promise<void> => {
  let resolvedExitCode = exitCode;
  try {
    await runWebBoundary(
      keepProcessAliveDuringEffect(stopLauncherForSignalEffect(signal, logger, stop)),
    );
  } catch (cause) {
    resolvedExitCode = 1;
    if (cause instanceof WebResourceError && cause.resource === "persistent-log") {
      boundary.reportFailure(cause);
    } else {
      try {
        await runWebBoundary(writeWebLogEffect(logger, "error", errorMessage(cause)));
      } catch (loggingCause) {
        boundary.reportFailure(loggingCause);
      }
    }
  }

  try {
    closeDuplicateTerminationLogAdmission();
    if (await awaitDuplicateTerminationLog()) resolvedExitCode = 1;
  } catch (duplicateLogCause) {
    boundary.reportFailure(duplicateLogCause);
    resolvedExitCode = 1;
  }

  try {
    await boundary.flush();
  } catch (flushCause) {
    boundary.reportFailure(flushCause);
    resolvedExitCode = 1;
  }
  boundary.exit(resolvedExitCode);
};

const cleanupStartedFrontendServerEffect = (
  server: FrontendServer,
  logger: WebLogger,
): Effect.Effect<void, WebError> =>
  Effect.gen(function* () {
    const closeExit = yield* Effect.exit(closeFrontendServerEffect(server));
    if (closeExit._tag === "Failure") {
      yield* writeWebLogEffect(
        logger,
        "error",
        errorMessage(causeToWebBoundaryError(closeExit.cause)),
      );
    }
  });

export const viteServerOptions = (options: LauncherOptions): ViteServerOptions => {
  const allowedPaths = [options.packageRoot, path.join(options.packageRoot, "../frontend/src")];
  if (options.workspaceMode) {
    const dependenciesRoot = path.join(options.workspaceRoot, "node_modules");
    allowedPaths.push(
      existsSync(dependenciesRoot) ? realpathSync(dependenciesRoot) : dependenciesRoot,
    );
  }
  const serverOptions: ViteServerOptions = {
    host: options.host?.trim() || LOCALHOST,
    port: options.frontendPort,
    strictPort: true,
    fs: {
      allow: allowedPaths,
    },
  };
  const externalUrl = options.externalUrl?.trim();
  const allowedHosts = ["localhost", ".localhost"];
  if (externalUrl) {
    const hostname = new URL(externalUrl).hostname;
    if (!isIpLiteral(hostname)) {
      allowedHosts.push(hostname, hostname.replace(/\.$/u, ""));
    }
  }
  const bindHostname = options.host?.trim();
  if (bindHostname && !isIpLiteral(bindHostname) && !isLoopbackHost(bindHostname)) {
    allowedHosts.push(bindHostname, bindHostname.replace(/\.$/u, ""));
  }
  if (allowedHosts.length > 2) {
    serverOptions.allowedHosts = [...new Set(allowedHosts)];
  }
  return serverOptions;
};

const startViteServerEffect = (
  options: LauncherOptions,
  runtimeConfig: Promise<string>,
  logger: WebLogger,
): Effect.Effect<StartedFrontendServer, WebError> =>
  Effect.gen(function* () {
    const { createServer } = yield* Effect.tryPromise({
      try: () => import("vite"),
      catch: webDependencyFailure("vite", "import"),
    });
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // The launcher owns the HTTP server and runs Vite in middleware mode. A Vite server with
        // its own HTTP server installs a SIGTERM handler that exits the process before the host
        // can stop its runtimes.
        const httpServer = createHttpServer();
        const server = yield* Effect.tryPromise({
          try: () =>
            createServer({
              root: options.packageRoot,
              configFile: path.join(options.packageRoot, "vite.config.ts"),
              appType: "spa",
              plugins: [
                {
                  name: "openducktor-runtime-config",
                  configureServer(devServer) {
                    devServer.middlewares.use(RUNTIME_CONFIG_PATH, (_request, response) => {
                      void writeRuntimeConfigResponse(
                        runtimeConfig,
                        response,
                        defaultWebSignalProcessBoundary.reportFailure,
                      );
                    });
                  },
                },
              ],
              server: {
                ...viteServerOptions(options),
                middlewareMode: true,
                ws: { server: httpServer },
              },
            }),
          catch: webDependencyFailure("vite", "create-server", {
            frontendPort: options.frontendPort,
          }),
        });
        httpServer.on("request", server.middlewares);
        const close = (): Promise<void> =>
          closeViteFrontendServer({ close: () => server.close(), httpServer });
        const startedServer = { close };

        const port = yield* restore(
          Effect.tryPromise({
            try: () =>
              listenOnTcpPort(httpServer, options.frontendPort, options.host?.trim() || LOCALHOST),
            catch: webDependencyFailure("vite", "listen", { frontendPort: options.frontendPort }),
          }),
        ).pipe(
          Effect.catch((error) =>
            preserveLauncherFailureAfterStop(
              error,
              closeFrontendServerEffect(startedServer),
              logger,
            ),
          ),
          Effect.onInterrupt(() =>
            cleanupStartedFrontendServerEffect(startedServer, logger).pipe(
              Effect.catch((cause) =>
                Effect.sync(() => defaultWebSignalProcessBoundary.reportFailure(cause)),
              ),
            ),
          ),
        );
        return { close, port };
      }),
    );
  });

const startFrontendServerEffect = (
  options: LauncherOptions,
  runtimeConfig: Promise<string>,
  logger: WebLogger,
): Effect.Effect<StartedFrontendServer, WebError> =>
  options.workspaceMode
    ? startViteServerEffect(options, runtimeConfig, logger)
    : startStaticFrontendServerEffect(options, runtimeConfig);

export const preserveLauncherFailureAfterStop = (
  launcherFailure: WebError,
  stop: Effect.Effect<void, WebError>,
  logger: WebLogger,
): Effect.Effect<never, WebError> =>
  Effect.gen(function* () {
    const failures: WebError[] = [launcherFailure];
    const stopExit = yield* Effect.exit(stop);
    if (stopExit._tag === "Failure") {
      const stopFailure = causeToWebBoundaryError(stopExit.cause);
      failures.push(stopFailure);
      const loggingExit = yield* Effect.exit(
        writeWebLogEffect(logger, "error", errorMessage(stopFailure)),
      );
      if (loggingExit._tag === "Failure") {
        failures.push(causeToWebBoundaryError(loggingExit.cause));
      }
    }
    const failure = combineWebErrors(
      "web.launcher.failure-cleanup",
      errorMessage(launcherFailure),
      failures,
    );
    return yield* failure ?? launcherFailure;
  });

const createLauncherLifecycle = (logger: WebLogger): Effect.Effect<WebLauncherLifecycle> =>
  createWebLauncherLifecycle({
    closeFrontend: closeFrontendServerEffect,
    logger,
    onSignalShutdownFailure: (cause) => {
      console.error(`OpenDucktor web fatal boundary: ${errorMessage(cause)}`);
      process.exit(1);
    },
    reportFailure: defaultWebSignalProcessBoundary.reportFailure,
    runSignalShutdown: runWebSignalShutdown,
    stopResources: ({ closeFrontend, hostBackend }) =>
      stopLauncherServicesEffect({ closeFrontend, hostBackend, logger }),
  });

const runStartedLauncherEffect = ({
  appToken,
  backendUrl,
  bindHost,
  developmentInstanceId,
  externalUrl,
  frontendServer,
  hostBackend,
  logger,
  owner,
}: {
  appToken: string;
  backendUrl: string;
  bindHost: string;
  developmentInstanceId: string | undefined;
  externalUrl: string | undefined;
  frontendServer: StartedFrontendServer;
  hostBackend: TypescriptHostBackend;
  logger: WebLogger;
  owner: WebLauncherLifecycle;
}): Effect.Effect<number, WebError> =>
  Effect.gen(function* () {
    const launcherExit = yield* Effect.exit(
      Effect.gen(function* () {
        yield* writeWebLogEffect(
          logger,
          "info",
          "Waiting for OpenDucktor TypeScript host readiness...",
        );
        yield* waitForBackendEffect(backendUrl, appToken, READINESS_TIMEOUT_MS, hostBackend);
        yield* logFrontendAvailability(
          frontendServer.port,
          backendUrl,
          developmentInstanceId,
          externalUrl,
          bindHost,
          logger,
        );

        const exitCode = yield* Effect.tryPromise({
          try: () => hostBackend.exited,
          catch: webDependencyFailure("typescript-host-backend", "await-exit"),
        });
        yield* owner.completeAfterHostExit();
        return exitCode;
      }),
    );

    if (launcherExit._tag === "Success") {
      return launcherExit.value;
    }
    return yield* preserveLauncherFailureAfterStop(
      causeToWebBoundaryError(launcherExit.cause),
      owner.stop(),
      logger,
    );
  });

const runWithLauncherSignalsEffect = <Success, Failure>(
  owner: WebLauncherLifecycle,
  operation: Effect.Effect<Success, Failure>,
): Effect.Effect<Success, Failure> => {
  const handleSigint = (): void => {
    owner.handleTermination("SIGINT", 130);
  };
  const handleSigterm = (): void => {
    owner.handleTermination("SIGTERM", 143);
  };
  // A closed terminal sends SIGHUP. Without a handler, Node exits before the host stops runtimes.
  const handleSighup = (): void => {
    owner.handleTermination("SIGHUP", 129);
  };

  return Effect.acquireUseRelease(
    Effect.sync(() => {
      process.on("SIGINT", handleSigint);
      process.on("SIGTERM", handleSigterm);
      process.on("SIGHUP", handleSighup);
    }),
    () => operation,
    () =>
      Effect.gen(function* () {
        process.off("SIGINT", handleSigint);
        process.off("SIGTERM", handleSigterm);
        process.off("SIGHUP", handleSighup);
        yield* owner.release();
      }),
  );
};

export const validateLauncherNetworkOptionsEffect = (options: {
  basePath: string | undefined;
  bindHost: string;
  externalUrl: string | undefined;
  remoteEndpoint?: string | undefined;
}): Effect.Effect<void, WebValidationError> =>
  Effect.gen(function* () {
    if (options.externalUrl !== undefined) {
      const origin = yield* parseHttpOriginEffect(
        options.externalUrl,
        "OpenDucktor web --external-url",
        {
          field: "externalUrl",
        },
      );
      if (!isLoopbackHost(origin.hostname) && origin.protocol !== "https:") {
        return yield* new WebValidationError({
          field: "externalUrl",
          message:
            "Network browser pages require HTTPS. Set --external-url to a reachable https:// URL, or use --host 127.0.0.1 without --external-url for local use.",
        });
      }
      if (!isLoopbackHost(origin.hostname) && options.remoteEndpoint !== undefined) {
        const endpoint = yield* parseHttpOriginEffect(
          options.remoteEndpoint,
          "OpenDucktor web --remote-endpoint",
          { allowPath: true, field: "remoteEndpoint" },
        );
        if (endpoint.protocol !== "https:") {
          return yield* new WebValidationError({
            field: "remoteEndpoint",
            message:
              "HTTPS network pages require an HTTPS remote work endpoint. Set --remote-endpoint or OPENDUCKTOR_REMOTE_ENDPOINT to an https:// URL served by your proxy.",
          });
        }
      }
    }
    const remoteExternalUrl = isRemoteExternalOrigin(options.externalUrl);
    if (!isLoopbackHost(options.bindHost) && !remoteExternalUrl) {
      return yield* new WebValidationError({
        field: "externalUrl",
        message:
          "OpenDucktor web binds a non-loopback host without a remote --external-url. Browsers cannot reach a loopback backend URL from another machine; set --external-url to the URL browsers will use.",
        details: { host: options.bindHost },
      });
    }
    if (options.basePath !== undefined && options.externalUrl === undefined) {
      return yield* new WebValidationError({
        field: "basePath",
        message:
          "OpenDucktor web serves the TypeScript host under --base-path without --external-url. The base path is only reachable through a reverse proxy; set --external-url to the URL browsers will use.",
        details: { basePath: options.basePath },
      });
    }
  });

const allocateRemotePortEffect = () =>
  Effect.tryPromise({
    try: async () => {
      const reservation = createPortReservation();
      const port = await listenOnTcpPort(reservation, 0, LOCALHOST);
      await new Promise<void>((resolve, reject) => {
        reservation.close((error) => (error ? reject(error) : resolve()));
      });
      return port;
    },
    catch: (cause) => toWebOperationError(cause, "remote.allocate-port"),
  });

export const runLauncherEffect = (
  options: LauncherOptions,
  logger: WebLogger,
): Effect.Effect<number, WebError> =>
  Effect.gen(function* () {
    const controlToken = randomUUID();
    const appToken = randomUUID();
    const runtimeConfig = Promise.withResolvers<string>();
    const developmentInstanceId = options.workspaceMode ? options.developmentInstanceId : undefined;
    // The CLI normalized the host and the base path.
    const bindHost = options.host ?? LOCALHOST;
    const { basePath } = options;
    const externalUrl = options.externalUrl?.trim();
    const remoteEndpoint = options.remoteEndpoint ?? process.env.OPENDUCKTOR_REMOTE_ENDPOINT;
    yield* validateLauncherNetworkOptionsEffect({
      basePath,
      bindHost,
      externalUrl,
      remoteEndpoint,
    });
    const networkBrowser = !isLoopbackHost(bindHost) || isRemoteExternalOrigin(externalUrl);
    const localConfig = networkBrowser ? Promise.withResolvers<string>() : runtimeConfig;
    yield* checkStartupSettingsEffect(
      resolveWebConfigDirScope(options.workspaceMode),
      process.env,
    ).pipe(Effect.mapError((cause) => toWebOperationError(cause, "web.launcher.check-settings")));
    const hostDiscoveryOptions = options.workspaceMode
      ? {
          developmentInstanceId: options.developmentInstanceId,
          workspaceMode: true as const,
        }
      : { workspaceMode: false as const };
    const owner = yield* createLauncherLifecycle(logger);

    return yield* runWithLauncherSignalsEffect(
      owner,
      Effect.gen(function* () {
        yield* writeWebLogEffect(logger, "info", "Starting OpenDucktor frontend server...");
        const frontendServer = yield* startFrontendServerEffect(
          { ...options, host: bindHost },
          runtimeConfig.promise,
          logger,
        );
        yield* owner.registerFrontend(frontendServer);
        let localFrontend = frontendServer;
        if (networkBrowser) {
          localFrontend = yield* startFrontendServerEffect(
            { ...options, host: LOCALHOST, frontendPort: 0 },
            localConfig.promise,
            logger,
          );
          const localServer = localFrontend;
          yield* owner.registerFrontend({
            close: async () => {
              const results = await Promise.allSettled([
                frontendServer.close(),
                localServer.close(),
              ]);
              for (const result of results) if (result.status === "rejected") throw result.reason;
            },
          });
        }
        yield* writeWebLogEffect(
          logger,
          "info",
          `Local operator URL: ${buildFrontendUrl(localFrontend.port, networkBrowser ? LOCALHOST : bindHost)}/`,
        );
        const frontendUrl = externalUrl ?? buildFrontendUrl(frontendServer.port, bindHost);
        const parsedExternalUrl = externalUrl === undefined ? undefined : new URL(externalUrl);
        if (
          parsedExternalUrl !== undefined &&
          portOfHttpOrigin(parsedExternalUrl) !== String(frontendServer.port)
        ) {
          yield* writeWebLogEffect(
            logger,
            "info",
            `The --external-url port does not match the frontend port ${frontendServer.port}. Browsers reach the frontend only through --external-url. Set --port to match, or map the port in the proxy.`,
          );
        }
        yield* writeWebLogEffect(logger, "info", "Starting OpenDucktor TypeScript host...");
        const hostBackendExit = yield* Effect.exit(
          startWebLauncherHostBackendEffect({
            noSandbox: options.noSandbox === true,
            port: networkBrowser ? 0 : options.backendPort,
            host: networkBrowser ? LOCALHOST : bindHost,
            ...(!networkBrowser &&
              basePath !== undefined && {
                basePath,
              }),
            frontendOrigin: networkBrowser
              ? buildFrontendUrl(localFrontend.port, LOCALHOST)
              : frontendUrl,
            ...(networkBrowser && { remoteFrontendOrigin: frontendUrl }),
            frontendPort: localFrontend.port,
            controlToken,
            appToken,
            onBackgroundFailure: defaultWebSignalProcessBoundary.reportFailure,
            logger,
            ...hostDiscoveryOptions,
          }),
        );
        if (hostBackendExit._tag === "Failure") {
          return yield* preserveLauncherFailureAfterStop(
            causeToWebBoundaryError(hostBackendExit.cause),
            owner.stop(),
            logger,
          );
        }
        const hostBackend = hostBackendExit.value;
        yield* owner.registerHost(hostBackend);
        if (!networkBrowser && parsedExternalUrl?.protocol === "https:" && basePath === undefined) {
          yield* writeWebLogEffect(
            logger,
            "info",
            `The --external-url origin is https without --base-path. The browser reaches the TypeScript host at https://${parsedExternalUrl.hostname}:${hostBackend.port}. Terminate TLS for that port in the proxy.`,
          );
        }
        const privateBackendUrl = buildBackendUrl(
          hostBackend.port,
          networkBrowser ? LOCALHOST : readinessHostForBind(bindHost),
        );
        if (networkBrowser) {
          localConfig.resolve(buildBrowserRuntimeConfigJson(privateBackendUrl, appToken));
          let remotePort =
            options.remotePort ??
            Number(process.env.OPENDUCKTOR_REMOTE_PORT ?? options.backendPort);
          if (remotePort === 0) {
            remotePort = yield* allocateRemotePortEffect();
          }
          const browserUrl = buildBrowserBackendUrl(
            basePath,
            frontendUrl,
            externalUrl,
            bindHost,
            remotePort,
          );
          const endpoint = remoteEndpoint ?? browserUrl;
          if (endpoint.startsWith("https:") && basePath === undefined) {
            yield* writeWebLogEffect(
              logger,
              "info",
              `The browser reaches the remote host at ${endpoint}. Terminate TLS in the proxy for listening port ${remotePort}.`,
            );
          }
          yield* hostBackend.remoteAccess
            .enable({
              listenHost: options.host ?? process.env.OPENDUCKTOR_REMOTE_HOST ?? bindHost,
              listenPort: remotePort,
              publicEndpoint: endpoint,
            })
            .pipe(
              Effect.catch((error) =>
                preserveLauncherFailureAfterStop(
                  new WebDependencyError({
                    dependency: "remote-listener",
                    operation: "enable",
                    message: `${error.failure.message} ${error.failure.nextAction}`,
                    cause: error,
                  }),
                  owner.stop(),
                  logger,
                ),
              ),
            );
          runtimeConfig.resolve(JSON.stringify({ mode: "remote", backendUrl: endpoint }));
        } else {
          const browserUrl = buildBrowserBackendUrl(
            basePath,
            frontendUrl,
            externalUrl,
            bindHost,
            hostBackend.port,
          );
          runtimeConfig.resolve(buildBrowserRuntimeConfigJson(browserUrl, appToken));
          const environment = { ...process.env };
          const remoteRequested =
            options.remoteEndpoint !== undefined ||
            [
              environment.OPENDUCKTOR_REMOTE_HOST,
              environment.OPENDUCKTOR_REMOTE_PORT,
              environment.OPENDUCKTOR_REMOTE_ENDPOINT,
            ].some((value) => value !== undefined);
          if (options.remoteEndpoint !== undefined)
            environment.OPENDUCKTOR_REMOTE_ENDPOINT = options.remoteEndpoint;
          if (remoteRequested && options.host !== undefined)
            environment.OPENDUCKTOR_REMOTE_HOST = bindHost;
          if (remoteRequested && options.remotePort !== undefined)
            environment.OPENDUCKTOR_REMOTE_PORT = String(
              options.remotePort === 0
                ? environment.OPENDUCKTOR_REMOTE_HOST === bindHost
                  ? hostBackend.port
                  : yield* allocateRemotePortEffect()
                : options.remotePort,
            );
          yield* hostBackend.remoteAccess.restore(environment);
        }
        return yield* runStartedLauncherEffect({
          appToken,
          backendUrl: privateBackendUrl,
          bindHost,
          developmentInstanceId,
          externalUrl,
          frontendServer,
          hostBackend,
          logger,
          owner,
        });
      }),
    );
  });

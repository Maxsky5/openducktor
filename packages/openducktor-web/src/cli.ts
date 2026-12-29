#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
// The CLI checks its arguments before it loads the host, so a wrong argument fails fast. Import
// only the light config modules of the host here.
import { validateDevelopmentInstanceId } from "@openducktor/host/development-instance";
import {
  ALLOW_PRODUCTION_CONFIG_FLAG,
  admitConfigDirScope,
} from "@openducktor/host/openducktor-config-dir";
import { Effect } from "effect";
import { parseBasePathEffect } from "./browser-url-validation";
import { isClosedTerminalError } from "./closed-terminal";
import {
  errorMessage,
  runWebBoundary,
  runWebSyncBoundary,
  type WebError,
  WebResourceError,
  WebValidationError,
} from "@openducktor/remote-host/effect/web-errors";
import type { LauncherOptions } from "./launcher";
import type { WebLogger } from "./logger";
import { parseHostEffect, parseHttpOriginEffect } from "@openducktor/remote-host/http-origin";

type CliOptions = {
  workspaceMode: boolean;
  allowProductionConfig?: true;
  frontendPort: number;
  backendPort: number;
  host?: string;
  externalUrl?: string;
  basePath?: string;
  remoteEndpoint?: string;
  remotePort?: number;
};

type CliInvocation =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Launch"; readonly options: CliOptions };

const DEFAULT_FRONTEND_PORT = 1420;
const DEFAULT_BACKEND_PORT = 14327;
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const createBrowserDevelopmentInstanceId = () =>
  validateDevelopmentInstanceId(`browser-${randomBytes(6).toString("hex")}`);

export const createLauncherOptions = (
  cliOptions: CliOptions,
  packageRoot: string,
): LauncherOptions => {
  const commonOptions = {
    packageRoot,
    frontendPort: cliOptions.frontendPort,
    backendPort: cliOptions.backendPort,
    ...(cliOptions.host !== undefined && { host: cliOptions.host }),
    ...(cliOptions.externalUrl !== undefined && {
      externalUrl: cliOptions.externalUrl,
    }),
    ...(cliOptions.remotePort !== undefined && { remotePort: cliOptions.remotePort }),
    ...(cliOptions.remoteEndpoint !== undefined && { remoteEndpoint: cliOptions.remoteEndpoint }),
    ...(cliOptions.basePath !== undefined && { basePath: cliOptions.basePath }),
  };
  if (cliOptions.workspaceMode) {
    return {
      ...commonOptions,
      developmentInstanceId: createBrowserDevelopmentInstanceId(),
      workspaceMode: true,
      workspaceRoot: path.resolve(packageRoot, "../.."),
    };
  }
  return {
    ...commonOptions,
    workspaceMode: false,
  };
};

const serviceUsage = `
  openducktor server [--host <address>] [--port <port>] [--remote-endpoint <url>] [--config-dir <root>] [--secret-key-file <path>]
  openducktor server pair|stop-pairing [--config-dir <root>] [--instance <id>]
  openducktor server token create [--runner <revoked-id>] [--config-dir <root>] [--instance <id>]
  openducktor server token revoke <token-id> [--config-dir <root>] [--instance <id>]
  openducktor runner [--profile <name> | --config-dir <root>] [--server <url> [--token <token>]] [--allow-http] [--secret-key-file <path>]
    With --server, paste the token at the hidden prompt or supply --token for automation.
    Restart the same profile without --server or --token.`;

const printHelp = (): void => {
  console.log(
    `Usage: openducktor-web [options]\n\nOptions:\n  --port <port>           Frontend port; 0 lets the OS assign it (workspace default 0, installed default ${DEFAULT_FRONTEND_PORT})\n  --backend-port <port>   Local host port; 0 lets the OS assign it (workspace default 0, installed default ${DEFAULT_BACKEND_PORT})\n  --host <host>           Bind address for the frontend and host; wrap IPv6 addresses in brackets, for example [::1]; use a Tailscale IP or 0.0.0.0 to reach them from another machine (default 127.0.0.1)\n  --external-url <origin> URL browsers use to reach the frontend, for example https://host.example; use an HTTPS proxy for network access\n  --base-path <path>      Serve the host under this path on the same origin, for example /api; use with a reverse proxy or Tailscale Serve\n  --remote-endpoint <url> Complete remote work endpoint for a proxy layout\n  --workspace             Serve the repo-local frontend with Vite for development\n  ${ALLOW_PRODUCTION_CONFIG_FLAG}  Acknowledge use of the production config directory in workspace mode\n  -h, --help              Show this help\n\nHeadless commands${serviceUsage}`,
  );
};

const invalidPortError = (raw: string, flag: string): WebValidationError =>
  new WebValidationError({
    message: `Invalid ${flag} value: ${raw}. Expected an integer between 0 and 65535.`,
    field: flag,
    details: { raw },
  });

const isKnownCliFlag = (value: string | undefined): boolean =>
  value === "--workspace" ||
  value === ALLOW_PRODUCTION_CONFIG_FLAG ||
  value === "--port" ||
  value === "--backend-port" ||
  value === "--host" ||
  value === "--external-url" ||
  value === "--base-path" ||
  value === "--remote-endpoint" ||
  value === "-h" ||
  value === "--help";

const readFlagValue = (
  args: readonly string[],
  index: number,
  flag: string,
): Effect.Effect<string | undefined, WebValidationError> =>
  Effect.gen(function* () {
    const value = args[index + 1];
    if (isKnownCliFlag(value)) {
      return yield* new WebValidationError({
        message: `Missing value for ${flag}.`,
        field: flag,
      });
    }
    return value;
  });

const parseExternalUrlEffect = (
  raw: string | undefined,
  flag: string,
): Effect.Effect<string, WebValidationError> =>
  Effect.gen(function* () {
    if (raw === undefined) {
      return yield* new WebValidationError({
        message: `Missing value for ${flag}.`,
        field: flag,
      });
    }
    const parsed = yield* parseHttpOriginEffect(raw.trim(), `OpenDucktor web ${flag}`);
    return parsed.origin;
  });

const parsePortEffect = (
  raw: string | undefined,
  flag: string,
): Effect.Effect<number, WebValidationError> =>
  Effect.gen(function* () {
    if (raw === undefined) {
      return yield* new WebValidationError({
        message: `Missing value for ${flag}.`,
        field: flag,
      });
    }
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return yield* invalidPortError(raw, flag);
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
      return yield* invalidPortError(raw, flag);
    }
    return parsed;
  });

export const parseCliArgsEffect = (
  args: string[],
): Effect.Effect<CliInvocation, WebValidationError> =>
  Effect.gen(function* () {
    const workspaceMode = args.includes("--workspace");
    const options: CliOptions = {
      workspaceMode,
      frontendPort: workspaceMode ? 0 : DEFAULT_FRONTEND_PORT,
      backendPort: workspaceMode ? 0 : DEFAULT_BACKEND_PORT,
    };

    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === "--workspace") {
        continue;
      }
      if (arg === ALLOW_PRODUCTION_CONFIG_FLAG) {
        options.allowProductionConfig = true;
        continue;
      }
      if (arg === "--port") {
        const value = yield* readFlagValue(args, index, "--port");
        options.frontendPort = yield* parsePortEffect(value, "--port");
        index += 1;
        continue;
      }
      if (arg === "--backend-port") {
        const value = yield* readFlagValue(args, index, "--backend-port");
        options.backendPort = yield* parsePortEffect(value, "--backend-port");
        options.remotePort = options.backendPort;
        index += 1;
        continue;
      }
      if (arg === "--host") {
        const value = yield* readFlagValue(args, index, "--host");
        options.host = yield* parseHostEffect(value, "--host");
        index += 1;
        continue;
      }
      if (arg === "--external-url") {
        const value = yield* readFlagValue(args, index, "--external-url");
        options.externalUrl = yield* parseExternalUrlEffect(value, "--external-url");
        index += 1;
        continue;
      }
      if (arg === "--remote-endpoint") {
        const value = yield* readFlagValue(args, index, "--remote-endpoint");
        if (value === undefined)
          return yield* new WebValidationError({
            field: "remoteEndpoint",
            message: "--remote-endpoint requires a complete work endpoint.",
          });
        options.remoteEndpoint = value;
        index += 1;
        continue;
      }
      if (arg === "--base-path") {
        const value = yield* readFlagValue(args, index, "--base-path");
        options.basePath = yield* parseBasePathEffect(value, "--base-path");
        index += 1;
        continue;
      }
      if (arg === "-h" || arg === "--help") {
        return { _tag: "Help" } as const;
      }

      return yield* new WebValidationError({
        message: `Unknown option: ${arg}`,
        field: "option",
        details: { option: arg },
      });
    }

    return { _tag: "Launch", options } as const;
  });

const runCliEffect = (
  cliOptions: CliOptions,
  logger: WebLogger,
  runLauncherEffect: typeof import("./launcher").runLauncherEffect,
): Effect.Effect<number, WebError> =>
  Effect.gen(function* () {
    return yield* runLauncherEffect(createLauncherOptions(cliOptions, packageRoot), logger);
  });

const runCli = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args[0] === "server" || args[0] === "runner") {
    process.title = `openducktor ${args[0]}`;
    process.argv.splice(3);
    if (args.includes("-h") || args.includes("--help")) {
      console.log(`Usage${serviceUsage}`);
      return;
    }
    try {
      const { runServiceCli } = await import("./service-cli");
      await runServiceCli(args, packageRoot);
    } catch (cause) {
      console.error(errorMessage(cause));
      process.exitCode = 1;
    }
    return;
  }
  const parseResult = await runWebBoundary(Effect.result(parseCliArgsEffect(args)));
  const invocation = parseResult._tag === "Success" ? parseResult.success : parseResult;
  if (invocation._tag === "Help") {
    printHelp();
    process.exit(0);
    return;
  }
  if (invocation._tag === "Failure" && args.includes("--workspace")) {
    console.error(errorMessage(invocation.failure));
    process.exit(1);
    return;
  }

  const { resolveWebConfigDirScope, runLauncherEffect } = await import("./launcher");
  const { createWebLogger, writeWebLogEffect } = await import("./logger");
  let logger: WebLogger;
  try {
    const options = invocation._tag === "Launch" ? invocation.options : undefined;
    const configDirScope = resolveWebConfigDirScope(options?.workspaceMode === true);
    admitConfigDirScope(configDirScope, options?.allowProductionConfig === true);
    logger = await runWebBoundary(createWebLogger({ configDirScope }));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(1);
    return;
  }

  const reportFailure = async (cause: unknown): Promise<void> => {
    if (cause instanceof WebResourceError && cause.resource === "persistent-log") {
      console.error(`OpenDucktor web fatal boundary: ${errorMessage(cause)}`);
      return;
    }
    try {
      await runWebBoundary(writeWebLogEffect(logger, "error", errorMessage(cause)));
    } catch (loggingCause) {
      console.error(`OpenDucktor web fatal boundary: ${errorMessage(loggingCause)}`);
    }
  };

  if (invocation._tag === "Failure") {
    await reportFailure(invocation.failure);
    process.exit(1);
    return;
  }
  let exitCode: number;
  try {
    exitCode = await runWebBoundary(runCliEffect(invocation.options, logger, runLauncherEffect));
  } catch (cause) {
    await reportFailure(cause);
    exitCode = 1;
  }
  process.exit(exitCode);
};

export const parseCliArgs = (args: string[]): CliOptions => {
  const invocation = runWebSyncBoundary(parseCliArgsEffect(args));
  if (invocation._tag === "Help") {
    printHelp();
    process.exit(0);
  }
  return invocation.options;
};

if (import.meta.main) {
  // Without a listener, the first line after the terminal closes ends the process before it stops
  // its runtimes.
  for (const output of [process.stdout, process.stderr])
    output.on("error", (error) => {
      if (!isClosedTerminalError(error)) throw error;
    });
  await runCli();
}

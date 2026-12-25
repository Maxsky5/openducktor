import {
  spawn,
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple,
  type StdioPipe,
} from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  assertOpenCodeV2Connection,
  type OpenCodeRuntimeConnection,
} from "@openducktor/adapters-opencode-sdk";
import { Effect } from "effect";
import { z } from "zod";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import {
  deleteEnvironmentVariable,
  setEnvironmentVariable,
} from "../../domain/runtimes/child-process-environment";
import type { StartupVariables } from "../../config/startup-environment";
import { resolveOpenCodeConfigDirectory } from "../../domain/runtimes/runtime-directories";
import { redactError } from "../../domain/runtimes/secret-redaction";
import {
  errorMessage,
  type HostOperationErrorAggregate,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { createRuntimeLaunch } from "../../infrastructure/process/runtime-launch";
import { resolveOpenCodeNpmShim } from "./opencode-npm-shim";
import {
  shouldStartDetachedProcessGroup,
  terminateProcessTree,
  waitForChildProcessClose,
  type ProcessTreePlatform,
  type ProcessTreeTerminator,
} from "../../infrastructure/process/process-tree";
import { RuntimeExecutableIncompatibleError } from "../../ports/runtime-executable-probe-port";
import {
  cleanRuntimeOutput,
  incompatibleRuntimeExecutableMessage,
  notReadyWithin,
  type RuntimeExecutableGuidance,
  runtimeExecutableStartError,
} from "../runtimes/runtime-executable-guidance";
import { trackManagedProcess } from "../../infrastructure/process/managed-processes";

const readinessLineSchema = z.object({ url: z.string() });

const OPENCODE_GUIDANCE: RuntimeExecutableGuidance = {
  kind: "opencode",
  requirement: "OpenDucktor needs OpenCode 2 or later.",
  update: "run `opencode upgrade`",
};

/** The executable started, but it is not an OpenCode 2 server. */
const unsupportedOpenCode = (
  executablePath: string,
  problem: string,
): RuntimeExecutableIncompatibleError =>
  new RuntimeExecutableIncompatibleError({
    message: incompatibleRuntimeExecutableMessage(OPENCODE_GUIDANCE, executablePath, problem),
  });

/** Reports an executable that is not OpenCode 2 on the saved path, where the user can fix it. */
export const toOpenCodePathError = <Failure>(
  cause: Failure | RuntimeExecutableIncompatibleError,
): Failure | HostValidationError =>
  cause instanceof RuntimeExecutableIncompatibleError
    ? new HostValidationError({
        field: "agentRuntimes.opencode.executablePath",
        message: cause.message,
        cause,
      })
    : cause;

const buildOpenCodeServeArguments = (profileArguments: readonly string[] = []): string[] => [
  "serve",
  ...profileArguments,
  "--stdio",
  "--port",
  "0",
  "--hostname",
  "127.0.0.1",
];

/**
 * The global config directory of an OpenCode process with `env`, by the rule of OpenCode
 * `packages/util/src/global.ts` and `global-roots.ts`.
 */
// OpenCode applies `OPENCODE_CONFIG_DIR` only when it is not empty (`packages/cli/src/server-process.ts`).
export const resolveOpenCodeGlobalConfigDirectory = (env: StartupVariables): string =>
  resolveOpenCodeConfigDirectory(env, homedir(), join);

type StandaloneChild = ChildProcessByStdio<Writable, Readable, Readable>;
export type OpenCodeStandaloneOptions = {
  readEnv?: ReadEnvironment;
  arguments?: readonly string[];
  redact?: (text: string) => string;
  platform?: ProcessTreePlatform;
  processTreeTerminator?: ProcessTreeTerminator;
  spawnProcess?: (
    command: string,
    args: string[],
    options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
  ) => StandaloneChild;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
};
export type OpenCodeStandaloneProcess = {
  waitReady: Effect.Effect<
    OpenCodeRuntimeConnection,
    HostOperationErrorAggregate | RuntimeExecutableIncompatibleError
  >;
  isClosed: () => boolean;
  closeDescription: () => string | null;
  onClose: (listener: () => void) => () => void;
  stop: Effect.Effect<void, HostOperationErrorAggregate>;
};

/** Own the process before waiting for its first stdout line or making a request. */
export const acquireOpenCodeStandalone = (
  input: OpenCodeStandaloneOptions & {
    executablePath: string;
    workingDirectory: string;
    runtimeId: string;
  },
): Effect.Effect<OpenCodeStandaloneProcess, HostOperationErrorAggregate> =>
  Effect.flatMap(input.readEnv ?? Effect.sync(() => process.env), (hostEnv) =>
    startOpenCodeStandalone(input, hostEnv),
  );

const startOpenCodeStandalone = (
  input: Parameters<typeof acquireOpenCodeStandalone>[0],
  hostEnv: NodeJS.ProcessEnv,
): Effect.Effect<OpenCodeStandaloneProcess, HostOperationErrorAggregate> =>
  Effect.try({
    try: () => {
      const platform = input.platform ?? process.platform;
      const password = randomBytes(32).toString("base64url");
      const env = { ...hostEnv };
      deleteEnvironmentVariable(env, "OPENCODE_SERVER_PASSWORD", platform);
      deleteEnvironmentVariable(env, "OPENCODE_SERVER_USERNAME", platform);
      setEnvironmentVariable(env, "OPENCODE_PASSWORD", password, platform);
      const launch = createRuntimeLaunch(
        input.executablePath,
        buildOpenCodeServeArguments(input.arguments),
        env,
        platform,
        resolveOpenCodeNpmShim,
      );
      const child = (input.spawnProcess ?? spawn)(launch.command, launch.args, {
        cwd: input.workingDirectory,
        detached: shouldStartDetachedProcessGroup(platform),
        env: launch.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: launch.windowsHide,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
      });
      let closed = false;
      let description: string | null = null;
      let stderr = "";
      let firstLine = "";
      let parsed = false;
      let stopped = false;
      const listeners = new Set<() => void>();
      const redact = (text: string) =>
        (input.redact ? input.redact(text) : text)
          .replaceAll(password, "[credential removed]")
          .replaceAll(
            Buffer.from(`opencode:${password}`).toString("base64"),
            "[credential removed]",
          );
      let resolveReady: (endpoint: string) => void;
      let rejectReady: (cause: unknown) => void;
      const readiness = new Promise<string>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      // The resource can be acquired before the caller starts waiting.
      readiness.catch(() => undefined);
      child.stdin.on("error", (cause) => rejectReady(cause));
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = redact(`${stderr}${chunk.toString("utf8")}`).slice(-16_384);
      });
      child.stdout.on("data", (chunk: Buffer) => {
        if (parsed) return;
        firstLine += chunk.toString("utf8");
        if (firstLine.length > 65_536) {
          parsed = true;
          rejectReady(new Error("OpenCode returned a readiness line that is too long"));
          return;
        }
        const end = firstLine.indexOf("\n");
        if (end < 0) return;
        parsed = true;
        const line = firstLine.slice(0, end).trim();
        let url: URL;
        try {
          url = new URL(readinessLineSchema.parse(JSON.parse(line)).url);
        } catch {
          rejectReady(
            unsupportedOpenCode(
              input.executablePath,
              `printed "${cleanRuntimeOutput(redact(line))}" instead of the OpenCode 2 readiness line`,
            ),
          );
          return;
        }
        if (
          url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          !url.port ||
          Number(url.port) <= 0 ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          url.pathname !== "/"
        ) {
          rejectReady(new Error("OpenCode did not return a loopback URL that it owns"));
          return;
        }
        resolveReady(url.origin);
      });
      child.once("error", (cause) => rejectReady(cause));
      child.once("close", (code, signal) => {
        closed = true;
        description = signal
          ? `process exited from signal ${signal}`
          : `process exited with code ${code}`;
        rejectReady(new Error(`OpenCode stopped before it was ready: ${stderr || description}`));
        for (const listener of listeners) listener();
      });
      if (!child.pid || child.pid <= 0) {
        child.stdin.end();
        child.kill();
        throw new Error("OpenCode started without a process ID. Select an OpenCode V2 executable.");
      }
      const pid = child.pid;
      trackManagedProcess(child, launch.managed);
      return {
        isClosed: () => closed,
        closeDescription: () => description,
        onClose: (listener: () => void) => {
          listeners.add(listener);
          if (closed) listener();
          return () => {
            listeners.delete(listener);
          };
        },
        waitReady: Effect.tryPromise({
          try: async (signal) => {
            const endpoint = await readiness;
            if (closed)
              throw new Error(`OpenCode stopped before authentication: ${stderr || description}`);
            const connection: OpenCodeRuntimeConnection = {
              runtimeId: input.runtimeId,
              endpoint,
              authentication: { type: "basic", username: "opencode", password },
              redact,
            };
            await assertOpenCodeV2Connection(connection, signal).catch(() => {
              throw unsupportedOpenCode(
                input.executablePath,
                "did not report an authenticated OpenCode 2 server",
              );
            });
            return connection;
          },
          catch: (cause) =>
            cause instanceof RuntimeExecutableIncompatibleError
              ? cause
              : runtimeExecutableStartError({
                  guidance: OPENCODE_GUIDANCE,
                  operation: "opencodeStandalone.start",
                  executablePath: input.executablePath,
                  detail: redact(errorMessage(cause)),
                }),
        }).pipe(
          Effect.timeoutOrElse({
            duration: `${input.startupTimeoutMs ?? 30_000} millis`,
            orElse: () =>
              Effect.fail(
                runtimeExecutableStartError({
                  guidance: OPENCODE_GUIDANCE,
                  operation: "opencodeStandalone.start",
                  executablePath: input.executablePath,
                  detail: notReadyWithin(input.startupTimeoutMs ?? 30_000),
                }),
              ),
          }),
        ),
        stop: Effect.suspend(() => {
          if (stopped) return Effect.void;
          child.stdin.end();
          return (input.processTreeTerminator ?? terminateProcessTree)({
            pid,
            label: "Owned OpenCode V2 runtime",
            isClosed: () => closed,
            waitForExit: (timeoutMs) => waitForChildProcessClose(child, () => closed, timeoutMs),
            stopTimeoutMs: input.stopTimeoutMs ?? 3_000,
          }).pipe(
            Effect.mapError((cause) => toHostOperationError(cause, "opencodeStandalone.stop")),
            Effect.tap(() =>
              Effect.sync(() => {
                stopped = true;
              }),
            ),
          );
        }),
      };
    },
    catch: (cause) =>
      toHostOperationError(
        input.redact ? redactError(cause, input.redact) : cause,
        "opencodeStandalone.spawn",
        {
          executablePath: input.executablePath,
        },
      ),
  });

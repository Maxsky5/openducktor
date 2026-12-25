import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Cause, Effect, Exit } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { createRuntimeLaunch } from "../../infrastructure/process/runtime-launch";
import { resolveCodexNpmShim } from "./codex-npm-shim";
import {
  type ProcessTreePlatform,
  type ProcessTreeTerminator,
  shouldStartDetachedProcessGroup,
  terminateProcessTree,
  waitForChildProcessClose,
} from "../../infrastructure/process/process-tree";
import { CodexAppServerClosedError } from "../../ports/codex-app-server-port";
import {
  RuntimeExecutableIncompatibleError,
  type RuntimeExecutableProbeError,
  type RuntimeExecutableProbePort,
} from "../../ports/runtime-executable-probe-port";
import {
  incompatibleRuntimeExecutableMessage,
  type RuntimeExecutableGuidance,
  runtimeExecutableStartError,
} from "../runtimes/runtime-executable-guidance";
import { useRuntimeProbeResource } from "../runtimes/runtime-executable-probe-lifecycle";
import { createCodexAppServerTransport } from "./codex-app-server-transport";
import type {
  CodexAppServerChildTransport,
  CodexTransportBaseError,
} from "./codex-app-server-transport-types";
import type { CodexChildProcess } from "./codex-runtime-cleanup";
import { trackManagedProcess } from "../../infrastructure/process/managed-processes";

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_STOP_TIMEOUT_MS = 3_000;

type CodexProbeTransport = Pick<
  CodexAppServerChildTransport,
  "close" | "notify" | "rejectPendingRequestsForShutdown" | "request"
>;

const CODEX_GUIDANCE: RuntimeExecutableGuidance = {
  kind: "codex",
  requirement: "OpenDucktor needs a Codex version with the `codex app-server` command.",
  update:
    "update Codex with the tool that installed it, for example `npm install -g @openai/codex@latest` or `brew upgrade --cask codex`",
};

/** Shows what a closed Codex process wrote and how it stopped, without the internal runtime ID. */
const codexFailureDetail = (cause: CodexTransportBaseError): string => {
  if (!(cause instanceof CodexAppServerClosedError) || !cause.details) return cause.message;
  const status = `Codex app-server ${cause.details.exit}`;
  return cause.details.stderr ? `${cause.details.stderr} (${status})` : status;
};

export const verifyCodexAppServerProtocol = (
  transport: CodexProbeTransport,
  clientVersion: string,
  executablePath: string,
): Effect.Effect<void, RuntimeExecutableProbeError> =>
  Effect.gen(function* () {
    yield* transport.request({
      method: "initialize",
      params: {
        clientInfo: {
          name: "openducktor",
          title: "OpenDucktor",
          version: clientVersion,
        },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          optOutNotificationMethods: [],
        },
      },
    });
    yield* transport.notify({ method: "initialized" });
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof HostValidationError
        ? new RuntimeExecutableIncompatibleError({
            message: incompatibleRuntimeExecutableMessage(
              CODEX_GUIDANCE,
              executablePath,
              "did not complete the Codex app-server initialization protocol",
            ),
            cause,
          })
        : runtimeExecutableStartError({
            guidance: CODEX_GUIDANCE,
            operation: "codexExecutableProbe.initialize",
            executablePath,
            detail: codexFailureDetail(cause),
            cause,
          }),
    ),
  );

const cleanupCodexProbe = ({
  child,
  closed,
  pid,
  processTreeTerminator,
  stopTimeoutMs,
  transport,
}: {
  child: CodexChildProcess;
  closed: () => boolean;
  pid: number;
  processTreeTerminator: ProcessTreeTerminator;
  stopTimeoutMs: number;
  transport: CodexProbeTransport;
}): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const pendingExit = yield* Effect.exit(transport.rejectPendingRequestsForShutdown());
    const processExit = yield* Effect.exit(
      processTreeTerminator({
        pid,
        label: "Codex executable probe",
        isClosed: closed,
        waitForExit: (timeoutMs) => waitForChildProcessClose(child, closed, timeoutMs),
        stopTimeoutMs,
      }),
    );
    const transportExit = yield* Effect.exit(transport.close());
    const failures = [pendingExit, processExit, transportExit]
      .filter(Exit.isFailure)
      .map((exit) => Cause.pretty(exit.cause));
    if (failures.length > 0) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "codexExecutableProbe.cleanup",
          message: failures.join("\n"),
          details: { pid },
        }),
      );
    }
  });

export type CreateCodexExecutableProbeInput = {
  clientVersion?: string;
  readEnv?: ReadEnvironment;
  requestTimeoutMs?: number;
  stopTimeoutMs?: number;
  platform?: ProcessTreePlatform;
  processTreeTerminator?: ProcessTreeTerminator;
};

export const createCodexExecutableProbe = ({
  clientVersion = "0.0.0",
  readEnv = Effect.sync(() => process.env),
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
  platform = process.platform,
  processTreeTerminator = terminateProcessTree,
}: CreateCodexExecutableProbeInput = {}): RuntimeExecutableProbePort => ({
  probeExecutable(executablePath, launch) {
    return useRuntimeProbeResource({
      acquire: Effect.gen(function* () {
        const env = launch?.env ?? (yield* readEnv);
        const command = yield* Effect.try({
          try: () =>
            createRuntimeLaunch(
              executablePath,
              ["app-server", ...(launch?.arguments ?? [])],
              env,
              platform,
              resolveCodexNpmShim,
            ),
          catch: (cause) =>
            toHostOperationError(cause, "codexExecutableProbe.buildCommand", { executablePath }),
        });
        const child = yield* Effect.try({
          try: (): CodexChildProcess =>
            spawn(command.command, command.args, {
              cwd: homedir(),
              detached: shouldStartDetachedProcessGroup(platform),
              env: command.env,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: command.windowsHide,
              windowsVerbatimArguments: command.windowsVerbatimArguments,
            }),
          catch: (cause) =>
            toHostOperationError(cause, "codexExecutableProbe.spawn", { executablePath }),
        });
        const handleEarlySpawnError = () => undefined;
        child.once("error", handleEarlySpawnError);
        trackManagedProcess(child, command.managed);
        const pid = child.pid;
        if (!pid || pid <= 0) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "codexExecutableProbe.spawn",
              message: `Failed to start Codex app-server with ${executablePath}: child process has no valid pid.`,
              details: { executablePath },
            }),
          );
        }
        let closed = false;
        child.once("close", () => {
          closed = true;
        });
        const transport = createCodexAppServerTransport(
          `executable-probe-${randomUUID()}`,
          child,
          requestTimeoutMs,
          () => undefined,
        );
        child.off("error", handleEarlySpawnError);
        return { child, closed: () => closed, pid, transport };
      }),
      probe: ({ transport }) =>
        verifyCodexAppServerProtocol(transport, clientVersion, executablePath),
      release: ({ child, closed, pid, transport }) =>
        cleanupCodexProbe({
          child,
          closed,
          pid,
          processTreeTerminator,
          stopTimeoutMs,
          transport,
        }),
      cleanupOperation: "codexExecutableProbe.cleanup",
    });
  },
});

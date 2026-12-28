import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import {
  createRuntimeLaunch,
  runtimeSpawnOptions,
} from "../../infrastructure/process/runtime-launch";
import { resolveCodexNpmShim } from "./codex-npm-shim";
import {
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
import { initializeCodexAppServer } from "./codex-app-server-initialize";
import { createCodexAppServerTransport } from "./codex-app-server-transport";
import type {
  CodexAppServerChildTransport,
  CodexTransportBaseError,
} from "./codex-app-server-transport-types";
import type { CodexChildProcess } from "./codex-runtime-cleanup";
import { trackManagedProcess } from "../../infrastructure/process/managed-processes";

const REQUEST_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 3_000;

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
  transport: Pick<CodexAppServerChildTransport, "notify" | "request">,
  clientVersion: string,
  executablePath: string,
): Effect.Effect<void, RuntimeExecutableProbeError> =>
  initializeCodexAppServer(transport, clientVersion).pipe(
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
  transport,
}: {
  child: CodexChildProcess;
  closed: () => boolean;
  pid: number;
  transport: Pick<CodexAppServerChildTransport, "close" | "rejectPendingRequestsForShutdown">;
}): Effect.Effect<void, HostOperationErrorAggregate> =>
  transport.rejectPendingRequestsForShutdown().pipe(
    Effect.andThen(
      terminateProcessTree({
        pid,
        label: "Codex executable probe",
        isClosed: closed,
        waitForExit: (timeoutMs) => waitForChildProcessClose(child, closed, timeoutMs),
        stopTimeoutMs: STOP_TIMEOUT_MS,
      }),
    ),
    Effect.mapError(
      (cause) =>
        new HostOperationError({
          operation: "codexExecutableProbe.cleanup",
          message: cause.message,
          details: { pid },
        }),
    ),
    Effect.ensuring(transport.close()),
  );

export type CreateCodexExecutableProbeInput = {
  clientVersion?: string;
  readEnv?: () => NodeJS.ProcessEnv;
};

export const createCodexExecutableProbe = ({
  clientVersion = "0.0.0",
  readEnv = () => process.env,
}: CreateCodexExecutableProbeInput = {}): RuntimeExecutableProbePort => ({
  probeExecutable(executablePath, launch) {
    return useRuntimeProbeResource({
      acquire: Effect.gen(function* () {
        const command = yield* Effect.try({
          try: () =>
            createRuntimeLaunch(
              executablePath,
              ["app-server", ...(launch?.arguments ?? [])],
              launch?.env ?? readEnv(),
              process.platform,
              resolveCodexNpmShim,
            ),
          catch: (cause) =>
            toHostOperationError(cause, "codexExecutableProbe.buildCommand", { executablePath }),
        });
        const child = yield* Effect.try({
          try: (): CodexChildProcess =>
            spawn(command.command, command.args, runtimeSpawnOptions(command, homedir())),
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
          REQUEST_TIMEOUT_MS,
          () => undefined,
        );
        child.off("error", handleEarlySpawnError);
        return { child, closed: () => closed, pid, transport };
      }),
      probe: ({ transport }) =>
        verifyCodexAppServerProtocol(transport, clientVersion, executablePath),
      release: ({ child, closed, pid, transport }) =>
        cleanupCodexProbe({ child, closed, pid, transport }),
      cleanupOperation: "codexExecutableProbe.cleanup",
    });
  },
});

import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import {
  type ProcessTreeTerminator,
  processTreeIsAlive,
  waitForChildProcessClose,
} from "../../infrastructure/process/process-tree";
import type { CodexAppServerTransportRegistry } from "./codex-app-server-transport-registry";
import type { CodexAppServerChildTransport } from "./codex-app-server-transport-types";

export type CodexChildProcess = ChildProcessByStdio<Writable, Readable, Readable>;

export const cleanupCodexRuntime = ({
  child,
  closed,
  codexAppServer,
  nextRuntimeId,
  pid,
  processTreeTerminator,
  stopTimeoutMs,
  transport,
}: {
  child: CodexChildProcess;
  closed: () => boolean;
  codexAppServer: CodexAppServerTransportRegistry;
  nextRuntimeId: string;
  pid: number;
  processTreeTerminator: ProcessTreeTerminator;
  stopTimeoutMs: number;
  transport: Pick<CodexAppServerChildTransport, "close" | "rejectPendingRequestsForShutdown">;
}) =>
  Effect.suspend(() => {
    codexAppServer.unregisterTransport(nextRuntimeId);
    return transport.rejectPendingRequestsForShutdown().pipe(
      Effect.andThen(
        processTreeTerminator({
          pid,
          label: `Codex app-server runtime ${nextRuntimeId}`,
          // A closed parent can leave its process group running.
          isClosed: () => closed() && !processTreeIsAlive(pid),
          waitForExit: (timeoutMs) => waitForChildProcessClose(child, closed, timeoutMs),
          stopTimeoutMs,
        }),
      ),
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "codexRuntime.cleanup",
            message: `process tree: ${cause.message}`,
            details: { runtimeId: nextRuntimeId },
          }),
      ),
      Effect.ensuring(transport.close()),
    );
  });

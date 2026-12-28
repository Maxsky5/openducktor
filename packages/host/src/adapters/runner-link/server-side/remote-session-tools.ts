import { isRunnerUnavailable } from "../../../application/runners/runner-failure";
import { CurrentRunner, withRunner } from "../../../ports/runner-registry-port";
import type { RuntimeQueryAdapterBinding } from "@openducktor/contracts/runner-link";
import { Deferred, Effect, Exit } from "effect";
import type {
  WorkspaceSessionImportAdapter,
  WorkspaceSessionImportAdapters,
} from "../../../application/workspaces/workspace-session-import-types";
import {
  HOST_ERRORS,
  HostOperationError,
  HostResourceError,
  keepOr,
  type HostResourceErrorAggregate,
} from "../../../effect/host-errors";
import type { ClaudeSessionMetadataPort } from "../../../ports/claude-session-metadata-port";
import type { ClaudeWorkingDirectoryRead } from "../../../ports/claude-session-metadata-port";
import type { RuntimeAdmissionPort } from "../../../ports/runtime-admission-port";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";
import { holdOverLink } from "../link-hold";

/** A failed admission call is an unavailable runtime, which the runtime controls report. */
const toUnavailable = (operation: string, failure: Error): HostResourceErrorAggregate =>
  keepOr(
    HostResourceError,
    (cause) =>
      new HostResourceError({ resource: "runtime", operation, message: cause.message, cause }),
  )(failure);

/**
 * The runtime admission of the runner. Each admission is one `runtimeAdmission.hold` call for the
 * life of the work. A runtime lifecycle action that cancels the admission interrupts the work of
 * the server, and the work fails with the error of the cancel. The runner holds the control until
 * the server cancels the call, so the action sees the work end as it does for a control of the
 * runner.
 */
export const createRemoteRuntimeAdmission = (runner: RunnerPort): RuntimeAdmissionPort => ({
  admit: (runtimeProfileId, effect) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const operation = "runtimeAdmission.hold";
        const cancelled = Deferred.makeUnsafe<never, HostResourceErrorAggregate>();
        const hold = yield* holdOverLink("runner", operation, (held: (value: void) => void) =>
          runner
            .invoke(
              operation,
              { runtimeProfileId },
              {
                onEvent: (event) => {
                  if (event.type === "admitted") held();
                  else
                    Deferred.doneUnsafe(
                      cancelled,
                      Exit.fail(
                        toUnavailable(operation, runner.readError(operation, event.failure)),
                      ),
                    );
                },
              },
            )
            .pipe(Effect.mapError((failure) => toUnavailable(operation, failure))),
        ).pipe(Effect.mapError((failure) => toUnavailable(operation, failure)));
        // A cancel or a lost link interrupts the work. A cancel that comes after the work ended
        // does not change its result.
        const outcome = yield* Effect.exit(
          restore(
            Effect.raceFirst(
              effect,
              Effect.raceFirst(
                Deferred.await(cancelled),
                hold.lost.pipe(Effect.mapError((failure) => toUnavailable(operation, failure))),
              ),
            ),
          ),
        );
        yield* hold.release;
        return yield* outcome;
      }),
    ),
});

// The runner releases scans and inspections when its link closes. A finalizer must
// never replace the result of an import with a cleanup failure.
const finishImport =
  (runnerId: string, operation: "closeScan" | "dispose") => (work: Effect.Effect<null, Error>) =>
    work.pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        isRunnerUnavailable(error, runnerId)
          ? Effect.void
          : Effect.logWarning(
              `Runner ${runnerId} failed sessionImport.${operation}: ${error.message}`,
            ),
      ),
    );

/**
 * The runtime adapters of the runner for the Workspace Session imports of the server. Each scan
 * and each read of a native conversation is a `sessionImport.*` operation on the runtime of the
 * adapter, which fails when that runtime restarted.
 */
export const createRemoteSessionImportAdapters = (
  runner: RunnerPort,
): WorkspaceSessionImportAdapters => {
  const adapterOf = (
    binding: RuntimeQueryAdapterBinding,
    owner: RunnerPort,
  ): WorkspaceSessionImportAdapter => {
    const call = runnerCaller(owner, HOST_ERRORS);
    return {
      binding,
      sessionImport: {
        scanSessions: ({ runnerId, workspaceId }) => {
          let scanId: string | null = null;
          let closed = false;
          // All operations on a scan use its original connection, also during cleanup.
          const closeScan = (id: string) =>
            owner
              .invoke("sessionImport.closeScan", { scanId: id })
              .pipe(finishImport(runnerId, "closeScan"));
          // The open runs to its end, so a close during the open still closes the scan.
          const open = Effect.uninterruptible(
            call("sessionImport.openScan", { adapter: binding, runnerId, workspaceId }).pipe(
              Effect.tap((opened) => {
                scanId = opened.scanId;
                return closed ? closeScan(opened.scanId) : Effect.void;
              }),
            ),
          );
          return {
            next: () =>
              Effect.gen(function* () {
                const id = scanId ?? (yield* open).scanId;
                const batch = yield* call("sessionImport.readScan", { scanId: id });
                return batch.done
                  ? { done: true as const, value: undefined }
                  : { done: false as const, value: batch.sessions };
              }),
            close: () =>
              Effect.suspend(() => {
                closed = true;
                return scanId === null ? Effect.void : closeScan(scanId);
              }),
          };
        },
        inspectSession: (request) =>
          call("sessionImport.inspect", { adapter: binding, request }).pipe(
            Effect.map(({ inspectionId, metadata, selectedModel, canDispose }) => ({
              metadata,
              selectedModel,
              ...(canDispose && {
                dispose: owner
                  .invoke("sessionImport.dispose", { inspectionId })
                  .pipe(finishImport(request.runnerId, "dispose")),
              }),
              attach: call("sessionImport.attach", { inspectionId }).pipe(Effect.asVoid),
            })),
          ),
      },
    };
  };
  return {
    resolveForScope: ({ runnerId, workspaceId, runtimeKind, runtimeProfileId }) =>
      Effect.gen(function* () {
        const owner = yield* CurrentRunner;
        const binding = yield* runnerCaller(runner, HOST_ERRORS)("runtimeQuery.resolveAdapter", {
          scope: { runnerId, workspaceId, runtimeKind, runtimeProfileId },
        });
        const pinned: RunnerPort = owner
          ? {
              readError: runner.readError,
              invoke: (name, input, options) =>
                withRunner(owner, runner.invoke(name, input, options)),
            }
          : runner;
        return adapterOf(binding, pinned);
      }),
  };
};

/** The native Claude metadata of the Claude folder of the runner. */
export const createRemoteClaudeSessionMetadata = (
  runner: RunnerPort,
): ClaudeSessionMetadataPort => ({
  readWorkingDirectories: (externalSessionIds) =>
    runner.invoke("claudeSessions.readWorkingDirectories", { externalSessionIds }).pipe(
      // The runner error keeps its message, which the callers show.
      Effect.mapError(
        (failure) =>
          new HostOperationError({
            operation: "claude.session.metadata.readWorkingDirectory",
            message: failure.message,
            cause: failure,
          }),
      ),
      Effect.map(
        ({ reads }) =>
          new Map(
            reads.map((read): [string, ClaudeWorkingDirectoryRead] => [
              read.externalSessionId,
              read.kind === "read"
                ? { kind: "read", directory: read.directory }
                : {
                    kind: "failed",
                    error: new HostOperationError({
                      operation: read.operation,
                      message: read.message,
                    }),
                  },
            ]),
          ),
      ),
    ),
});

/** The runner work of the server that reads the live session adapters or native session files. */
export type ServerSessionToolLink = {
  readonly runtimeAdmission: RuntimeAdmissionPort;
  readonly sessionImports: WorkspaceSessionImportAdapters;
  readonly claudeSessionMetadata: ClaudeSessionMetadataPort;
};

export const createServerSessionToolLink = (runner: RunnerPort): ServerSessionToolLink => ({
  runtimeAdmission: createRemoteRuntimeAdmission(runner),
  sessionImports: createRemoteSessionImportAdapters(runner),
  claudeSessionMetadata: createRemoteClaudeSessionMetadata(runner),
});

import { TERMINAL_PROTOCOL_VERSION } from "@openducktor/contracts";
import { Effect } from "effect";
import type { TerminalPtyHandle } from "../../ports/terminal-pty-port";
import { TERMINAL_LIMITS } from "./terminal-limits";
import { TerminalServiceError } from "./terminal-service-error";
import {
  beginTerminalClose,
  forgetTerminalSession,
  exitTerminalSession,
  isCommandRunning,
  isLiveTerminal,
  markTerminalCloseFailed,
  markTerminalOverflowed,
  settleCommandRun,
  type TerminalSession,
} from "./terminal-session";
import type { TerminalOutputEvents } from "./terminal-session-output";
import type { createTerminalMetadata } from "./terminal-metadata";

export type TerminalOperation = ConstructorParameters<typeof TerminalServiceError>[0]["operation"];

export const terminalFailure = (
  code: ConstructorParameters<typeof TerminalServiceError>[0]["code"],
  operation: TerminalOperation,
  message: string,
  terminalId?: string,
  cause?: unknown,
): TerminalServiceError => {
  const fields = {
    code,
    operation,
    message,
  };
  if (terminalId && cause !== undefined) {
    return new TerminalServiceError({ ...fields, terminalId, cause });
  }
  if (terminalId) {
    return new TerminalServiceError({ ...fields, terminalId });
  }
  if (cause !== undefined) {
    return new TerminalServiceError({ ...fields, cause });
  }
  return new TerminalServiceError(fields);
};

export const terminalOperationFailure = (
  cause: unknown,
  operation: TerminalOperation,
): TerminalServiceError =>
  cause instanceof TerminalServiceError
    ? cause
    : terminalFailure(
        "protocol_error",
        operation,
        `Terminal ${operation} failed unexpectedly.`,
        undefined,
        cause,
      );

export const createTerminalSessionLifecycle = ({
  now,
  sessions,
  metadata,
}: {
  now: () => Date;
  sessions: Map<string, TerminalSession>;
  metadata: ReturnType<typeof createTerminalMetadata>;
}) => {
  const getSession = (terminalId: string, operation: TerminalOperation): TerminalSession => {
    const session = sessions.get(terminalId);
    if (!session) {
      throw terminalFailure(
        "terminal_not_found",
        operation,
        `Terminal not found: ${terminalId}`,
        terminalId,
      );
    }
    return session;
  };

  const emitLifecycle = (session: TerminalSession): void => {
    metadata.changed(session);
    const exit = session.summary.exit;
    const event: Parameters<TerminalSession["output"]["publish"]>[0] = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "lifecycle",
      ...session.ref,
      lifecycle: session.summary.lifecycle,
    };
    if (exit) {
      event.finalSequence = exit.finalSequence;
      event.exitCode = exit.exitCode;
      event.signal = exit.signal;
    }
    applyStreamEvents(session, session.output.publish(event));
  };

  const handleFailure = (session: TerminalSession): void => {
    markTerminalCloseFailed(session);
    emitLifecycle(session);
  };

  const pruneExited = (): void => {
    const cutoff = now().getTime() - TERMINAL_LIMITS.exitedRetentionMs;
    const exited = [...sessions.values()]
      .filter((session) => !isLiveTerminal(session))
      .sort((left, right) => left.summary.createdAt.localeCompare(right.summary.createdAt));
    const expired = exited.filter(
      (session) =>
        new Date(session.summary.exit?.exitedAt ?? session.summary.createdAt).getTime() < cutoff,
    );
    const overCapacity = exited.slice(
      0,
      Math.max(0, exited.length - TERMINAL_LIMITS.retainedExited),
    );
    for (const session of new Set([...expired, ...overCapacity])) {
      forgetTerminalSession(session);
      applyStreamEvents(
        session,
        session.output.publish({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "terminal_forgotten",
          ...session.ref,
        }),
      );
      sessions.delete(session.summary.terminalId);
      metadata.remove(session.summary);
    }
  };

  const handleExit = (
    session: TerminalSession,
    exitCode: number | null,
    signal: string | null,
  ): void => {
    if (
      !exitTerminalSession(session, {
        exitCode,
        signal,
        exitedAt: now().toISOString(),
      })
    )
      return;
    emitLifecycle(session);
    pruneExited();
  };

  function terminateForOverflow(session: TerminalSession): void {
    if (!markTerminalOverflowed(session)) return;
    applyStreamEvents(
      session,
      session.output.publish({
        version: TERMINAL_PROTOCOL_VERSION,
        type: "output_overflow",
        ...session.ref,
      }),
    );
    const handle = session.resources.handle;
    if (!handle) return;
    beginTerminalClose(session);
    emitLifecycle(session);
    Effect.runFork(
      handle.terminate().pipe(
        Effect.tap(() => Effect.sync(() => handleExit(session, null, "output_overflow"))),
        Effect.tapError(() => Effect.sync(() => handleFailure(session))),
      ),
    );
  }

  // A command process can end while its flow control runs. Its failure does not stop the shell.
  function terminateCurrentForOverflow(
    session: TerminalSession,
    handle: TerminalSession["resources"]["handle"],
  ): void {
    if (session.resources.handle === handle) terminateForOverflow(session);
  }

  function applyStreamEvents(session: TerminalSession, events: TerminalOutputEvents): void {
    for (const event of events) {
      if (event.type === "overflow") {
        terminateForOverflow(session);
      } else if (
        event.type === "resume_requested" ||
        (event.type === "attachments_empty" && session.resources.handle)
      ) {
        const handle = session.resources.handle;
        Effect.runFork(
          session.output.resumeIfUnblocked(handle).pipe(
            Effect.tap((resumeEvents) =>
              Effect.sync(() => applyStreamEvents(session, resumeEvents)),
            ),
            Effect.tapError(() => Effect.sync(() => terminateCurrentForOverflow(session, handle))),
          ),
        );
      } else if (event.type === "pause_requested" && session.resources.handle) {
        const handle = session.resources.handle;
        Effect.runFork(
          session.output.pauseIfRequested(handle).pipe(
            Effect.tap((pauseEvents) => Effect.sync(() => applyStreamEvents(session, pauseEvents))),
            Effect.tapError(() => Effect.sync(() => terminateCurrentForOverflow(session, handle))),
          ),
        );
      }
    }
  }

  const hasChildProcesses = (session: TerminalSession, handle: TerminalPtyHandle) =>
    handle
      .hasChildProcesses()
      .pipe(
        Effect.mapError((cause) =>
          terminalFailure(
            "close_failed",
            "close",
            `Failed to determine whether ${session.summary.label} has running commands.`,
            session.summary.terminalId,
            cause,
          ),
        ),
      );

  /**
   * A host command, or a command that the shell integration reports, is busy without a process
   * inspection. A command of the shell itself, such as `read`, has no child process.
   */
  const isBusy = (session: TerminalSession) =>
    Effect.suspend(() => {
      if (!isLiveTerminal(session)) return Effect.succeed(false);
      if (isCommandRunning(session) || session.command !== null) return Effect.succeed(true);
      const { handle } = session.resources;
      return handle ? hasChildProcesses(session, handle) : Effect.succeed(false);
    });

  const closeSession = (session: TerminalSession, confirmTerminate: boolean) =>
    Effect.gen(function* () {
      const terminalId = session.summary.terminalId;
      const handle = session.resources.handle;
      if (!confirmTerminate && (yield* isBusy(session))) {
        return yield* Effect.fail(
          terminalFailure(
            "confirmation_required",
            "close",
            `${session.summary.label} has a running command.`,
            terminalId,
          ),
        );
      }
      if (handle) {
        beginTerminalClose(session);
        emitLifecycle(session);
        const result = yield* Effect.result(handle.terminate());
        if (result._tag === "Failure") {
          handleFailure(session);
          const message = `Failed to terminate terminal ${terminalId}: ${result.failure.message} Retry Close to stop the terminal.`;
          yield* Effect.promise(() => session.screen.parsed());
          if (session.commandRun?.phase === "command") {
            session.commandRun.phase = "shell";
            session.command = null;
            session.runningCommand = null;
            metadata.changed(session);
          }
          settleCommandRun(session, (outputTail) => ({ type: "failed", message, outputTail }));
          return yield* Effect.fail(
            terminalFailure("close_failed", "close", message, terminalId, result.failure),
          );
        }
      }
      applyStreamEvents(
        session,
        session.output.publish({
          version: TERMINAL_PROTOCOL_VERSION,
          type: "terminal_forgotten",
          ...session.ref,
        }),
      );
      forgetTerminalSession(session);
      sessions.delete(terminalId);
      metadata.remove(session.summary);
    }).pipe(session.operations.run);

  const closeSessions = (
    targets: readonly TerminalSession[],
    operation: "close_by_task" | "close_by_workspace_session" | "dispose",
  ): Effect.Effect<string[], TerminalServiceError> =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach(
        targets,
        (session) =>
          Effect.result(closeSession(session, true)).pipe(
            Effect.map((result) => ({ terminalId: session.summary.terminalId, result })),
          ),
        { concurrency: TERMINAL_LIMITS.livePerHost },
      );
      const errors = results.flatMap(({ terminalId, result }) =>
        result._tag === "Failure" ? [{ terminalId, message: result.failure.message }] : [],
      );
      const closedTerminalIds = results.flatMap(({ terminalId, result }) =>
        result._tag === "Success" ? [terminalId] : [],
      );
      if (errors.length > 0) {
        const context = operation === "dispose" ? " during shutdown" : "";
        const message =
          operation === "close_by_workspace_session"
            ? `Failed to terminate terminal(s) ${errors.map(({ terminalId }) => terminalId).join(", ")}. Retry after resolving the stop failure.`
            : `Failed to terminate ${errors.length} terminal(s)${context}.`;
        return yield* Effect.fail(
          new TerminalServiceError({
            code: "close_failed",
            operation,
            message,
            details: { errors },
            closedTerminalIds,
          }),
        );
      }
      return closedTerminalIds;
    });

  return {
    applyStreamEvents,
    closeSession,
    closeSessions,
    getSession,
    handleExit,
    handleFailure,
    isBusy,
    pruneExited,
  };
};

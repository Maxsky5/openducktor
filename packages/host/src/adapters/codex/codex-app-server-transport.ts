import { createInterface } from "node:readline";
import { type CodexAppServerJsonObject } from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import { z } from "zod";
import { redactError } from "../../domain/runtimes/secret-redaction";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import {
  CodexAppServerClosedError,
  type CodexAppServerRespondInput,
  type CodexAppServerStreamEvent,
} from "../../ports/codex-app-server-port";
import {
  type CodexAppServerClientRequest,
  parseCodexAppServerRequestResult,
} from "../../ports/codex-app-server-protocol";
import { acquirePendingResponse } from "./codex-app-server-pending-response";
import {
  writeCodexAppServerRequestLine,
  type CodexAppServerRequestLineMessage,
} from "./codex-app-server-request-writer";
import {
  appendCapturedStderr,
  parseCodexRpcError,
  parseStreamMessage,
  readCodexMessageRouting,
  redactJsonObject,
  respondToAutomaticServerRequest,
} from "./codex-app-server-transport-messages";
import type {
  CodexAppServerChildTransport,
  CodexAppServerEventEmitter,
  CodexChildProcess,
  PendingCodexAppServerRequest,
} from "./codex-app-server-transport-types";
import {
  type CodexTransportNotifyMessage,
  type CodexTransportResponseMessage,
  writeJsonLine,
} from "./codex-json-line-writer";
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
const parsedStdoutJsonObjectSchema = z.custom<CodexAppServerJsonObject>(
  (value) => value !== null && !Array.isArray(value) && value instanceof Object,
);
const exitDetail = (exitCode: number | null, signal: NodeJS.Signals | null): string =>
  signal === null ? `process exited with code ${exitCode}` : `process exited from signal ${signal}`;

export const createCodexAppServerTransport = (
  runtimeId: string,
  child: CodexChildProcess,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  eventEmitter: CodexAppServerEventEmitter,
  onFatalError?: (error: Error) => void,
  redact: (text: string) => string = (text) => text,
): CodexAppServerChildTransport => {
  let nextRequestId = 1;
  let closed = false;
  let fatalError: Error | null = null;
  const pending = new Map<number, PendingCodexAppServerRequest>();
  const lateRequestIds = new Map<number, NodeJS.Timeout>();
  let stderrOutput = "";
  let stdoutClosed = false;
  let stderrClosed = false;
  let unexpectedStdoutCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const clearLateRequestIds = (): void => {
    for (const timeout of lateRequestIds.values()) {
      clearTimeout(timeout);
    }
    lateRequestIds.clear();
  };

  const clearUnexpectedStdoutCloseTimer = (): void => {
    if (unexpectedStdoutCloseTimer === null) {
      return;
    }
    clearTimeout(unexpectedStdoutCloseTimer);
    unexpectedStdoutCloseTimer = null;
  };

  const failFast = (error: Error): void => {
    if (closed) return;
    fatalError = error;
    closed = true;
    clearUnexpectedStdoutCloseTimer();
    clearLateRequestIds();
    for (const request of pending.values()) {
      request.reject(error);
    }
    pending.clear();
    onFatalError?.(error);
  };

  const ensureOpen = (): void => {
    if (fatalError) {
      throw fatalError;
    }
    if (closed) {
      throw new HostResourceError({
        resource: "codexAppServerTransport",
        operation: "codexAppServerTransport.ensureOpen",
        message: `Codex app-server transport for runtime ${runtimeId} is closed`,
        details: { runtimeId },
      });
    }
  };

  const ensureOpenEffect = () =>
    Effect.try({
      try: ensureOpen,
      catch: (cause) =>
        toHostOperationError(cause, "codexAppServerTransport.ensureOpen", { runtimeId }),
    });

  const sendMessage = (
    message: CodexTransportResponseMessage | CodexTransportNotifyMessage,
    onIssued?: () => void,
  ) =>
    Effect.gen(function* () {
      yield* ensureOpenEffect();
      yield* writeJsonLine(child.stdin, message, onIssued).pipe(
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: "codexAppServerTransport.sendMessage",
              message: `Failed writing Codex app-server message for runtime ${runtimeId}`,
              cause: error,
              details: { runtimeId },
            }),
        ),
      );
    });

  const sendRequestMessage = (
    message: CodexAppServerRequestLineMessage,
    markWriteStarted: () => void,
  ) =>
    Effect.gen(function* () {
      yield* ensureOpenEffect();
      yield* writeCodexAppServerRequestLine({
        stdin: child.stdin,
        payload: message,
        runtimeId,
        markWriteStarted,
      });
    });

  const dropLateRequestId = (id: number): boolean => {
    const timeout = lateRequestIds.get(id);
    if (!timeout) {
      return false;
    }
    clearTimeout(timeout);
    lateRequestIds.delete(id);
    return true;
  };

  const keepLateRequestId = (id: number): void => {
    // Keep each sent request ID for one timeout window to accept one late response.
    const timeout = setTimeout(() => lateRequestIds.delete(id), requestTimeoutMs);
    lateRequestIds.set(id, timeout);
  };

  const resolveResponse = (id: number, message: CodexAppServerJsonObject): void => {
    const request = pending.get(id);
    if (!request) {
      if (dropLateRequestId(id)) {
        return;
      }
      failFast(
        new HostValidationError({
          message: `Received Codex app-server response with unexpected id ${id} for ${runtimeId}`,
          field: "id",
          details: { runtimeId, id },
        }),
      );
      return;
    }

    if ("error" in message) {
      request.reject(parseCodexRpcError(runtimeId, id, request.method, message.error, redact));
      return;
    }
    const result = message.result;
    if (!("result" in message) || result === undefined) {
      request.reject(
        new HostValidationError({
          message: `Codex app-server response ${id} for runtime ${runtimeId} is missing result or error`,
          field: "result",
          details: { runtimeId, id },
        }),
      );
      return;
    }
    const parsedResultEffect = Effect.try({
      try: () => parseCodexAppServerRequestResult(request.method, result),
      catch: (cause) => {
        const redactedCause = redactError(cause, redact);
        return new HostValidationError({
          message: redactedCause.message,
          cause: redactedCause,
          field: "result",
          details: { runtimeId, id, method: request.method },
        });
      },
    });
    const parsedResult = Effect.runSync(Effect.result(parsedResultEffect));
    if (parsedResult._tag === "Failure") {
      request.reject(parsedResult.failure);
      return;
    }
    request.resolve(parsedResult.success);
  };
  type StreamEventInput =
    | Omit<Extract<CodexAppServerStreamEvent, { kind: "notification" }>, "receivedAt">
    | Omit<Extract<CodexAppServerStreamEvent, { kind: "server_request" }>, "receivedAt">;
  const emitEvent = (event: StreamEventInput) => {
    const receivedEvent: CodexAppServerStreamEvent = {
      ...event,
      receivedAt: new Date().toISOString(),
    };
    try {
      eventEmitter(receivedEvent);
    } catch (error) {
      failFast(
        new HostOperationError({
          operation: "codexAppServerTransport.emitEvent",
          message: `Failed emitting Codex app-server ${event.kind} event for runtime ${runtimeId}`,
          cause: redactError(error, redact),
          details: { runtimeId, eventKind: event.kind },
        }),
      );
    }
  };

  const rejectPendingRequests = (operation: string, message: string): void => {
    clearLateRequestIds();
    for (const [id, request] of pending) {
      request.reject(
        new HostResourceError({
          resource: "codexAppServerTransport",
          operation,
          message,
          details: { runtimeId, requestId: id },
        }),
      );
    }
    pending.clear();
  };

  const handleMessage = (rawMessageRecord: CodexAppServerJsonObject): void => {
    const messageRecord = redactJsonObject(rawMessageRecord, redact);
    const { responseId, serverRequestId, hasMethod, hasResponse } =
      readCodexMessageRouting(messageRecord);

    if (hasResponse) {
      if (responseId === null) {
        failFast(
          new HostValidationError({
            message: `Codex app-server response for ${runtimeId} is missing a numeric id`,
            field: "id",
            details: { runtimeId },
          }),
        );
        return;
      }
      resolveResponse(responseId, messageRecord);
      return;
    }

    if (hasMethod && serverRequestId === null) {
      try {
        const notification = parseStreamMessage(runtimeId, messageRecord, "notification");
        emitEvent({
          runtimeId,
          kind: "notification",
          message: notification,
        });
      } catch (error) {
        failFast(
          toHostOperationError(
            redactError(error, redact),
            "codexAppServerTransport.parseNotification",
            {
              runtimeId,
            },
          ),
        );
      }
      return;
    }

    if (hasMethod && serverRequestId !== null) {
      try {
        const request = parseStreamMessage(runtimeId, messageRecord, "server_request");
        if (respondToAutomaticServerRequest(request, sendMessage, failFast)) {
          return;
        }
        emitEvent({
          runtimeId,
          kind: "server_request",
          message: request,
        });
      } catch (error) {
        failFast(
          toHostOperationError(
            redactError(error, redact),
            "codexAppServerTransport.parseServerRequest",
            {
              runtimeId,
            },
          ),
        );
      }
      return;
    }

    failFast(
      new HostValidationError({
        message: `Codex app-server stdout message for ${runtimeId} is not valid JSON-RPC`,
        details: { runtimeId },
      }),
    );
  };

  const processClosedError = (detail: string): CodexAppServerClosedError => {
    const stderr = redact(stderrOutput.trim());
    return new CodexAppServerClosedError({
      operation: "codexAppServerTransport.childProcess",
      message:
        stderr.length > 0
          ? `Codex app-server ${detail} for runtime ${runtimeId}: ${stderr}`
          : `Codex app-server ${detail} for runtime ${runtimeId}`,
      details: { runtimeId, stderr, exit: detail },
    });
  };
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (closed || !trimmed) return;
    try {
      const parsedMessage = parsedStdoutJsonObjectSchema.safeParse(JSON.parse(trimmed));
      if (!parsedMessage.success) {
        failFast(
          new HostValidationError({
            message: `Codex app-server stdout message for ${runtimeId} must be an object`,
            details: { runtimeId },
          }),
        );
        return;
      }
      handleMessage(parsedMessage.data);
    } catch (error) {
      failFast(
        new HostValidationError({
          message: `Invalid Codex app-server JSON on stdout for runtime ${runtimeId}: ${redact(trimmed)}`,
          cause: redactError(error, redact),
          details: { runtimeId },
        }),
      );
    }
  });
  lines.on("close", () => {
    stdoutClosed = true;
    if (closed) return;
    unexpectedStdoutCloseTimer = setTimeout(() => {
      unexpectedStdoutCloseTimer = null;
      if (closed || fatalError) return;
      // The process can exit before its `close` event, which also waits for stderr.
      const exited = child.exitCode !== null || child.signalCode !== null;
      const detail = exited ? `closed: ${exitDetail(child.exitCode, child.signalCode)}` : null;
      failFast(processClosedError(detail ?? "stdout closed unexpectedly"));
    }, 25);
  });
  const stderrLines = createInterface({ input: child.stderr });
  stderrLines.on("line", (line) => {
    if (line.trim().length > 0) {
      stderrOutput = appendCapturedStderr(stderrOutput, redact(line));
    }
  });
  stderrLines.on("close", () => {
    stderrClosed = true;
  });
  child.stderr.on("error", (error) => failFast(redactError(error, redact)));
  child.stdin.on("error", (error) => failFast(redactError(error, redact)));
  child.once("error", (error) => failFast(redactError(error, redact)));
  child.once("close", (exitCode, signal) => {
    clearUnexpectedStdoutCloseTimer();
    if (!closed) {
      failFast(processClosedError(`closed: ${exitDetail(exitCode, signal)}`));
      return;
    }
    closed = true;
  });

  return {
    request(input: CodexAppServerClientRequest, onResponse?: () => void) {
      return Effect.gen(function* () {
        yield* ensureOpenEffect();
        const id = nextRequestId++;
        return yield* Effect.acquireUseRelease(
          acquirePendingResponse({
            id,
            method: input.method,
            onResponse,
            pending,
            keepLateRequestId,
            requestTimeoutMs,
            runtimeId,
          }),
          ({ markWriteStarted, response }) =>
            Effect.gen(function* () {
              yield* sendRequestMessage(
                {
                  jsonrpc: "2.0",
                  id,
                  ...input,
                },
                markWriteStarted,
              );
              return yield* response;
            }),
          ({ release }, exit) =>
            Effect.sync(() => release({ keepRequestId: Exit.hasInterrupts(exit) })),
        );
      });
    },
    notify(notification) {
      return sendMessage({
        jsonrpc: "2.0",
        ...notification,
      });
    },
    respond({ requestId, result, error, onIssued }: Omit<CodexAppServerRespondInput, "runtimeId">) {
      return Effect.gen(function* () {
        if (result !== undefined && error !== undefined) {
          return yield* Effect.fail(
            new HostValidationError({
              message: `Codex app-server response for runtime ${runtimeId} cannot include both result and error`,
              details: { runtimeId, requestId },
            }),
          );
        }
        if (result === undefined && error === undefined) {
          return yield* Effect.fail(
            new HostValidationError({
              message: `Codex app-server response for runtime ${runtimeId} must include either result or error`,
              details: { runtimeId, requestId },
            }),
          );
        }
        const response: CodexTransportResponseMessage = {
          jsonrpc: "2.0",
          id: requestId,
        };
        if (result !== undefined) response.result = result;
        if (error !== undefined) response.error = error;
        yield* sendMessage(response, onIssued);
      });
    },
    rejectPendingRequestsForShutdown() {
      return Effect.sync(() => {
        closed = true;
        rejectPendingRequests(
          "codexAppServerTransport.rejectPendingRequestsForShutdown",
          `Codex app-server transport for runtime ${runtimeId} is shutting down`,
        );
      });
    },
    close() {
      return Effect.sync(() => {
        clearUnexpectedStdoutCloseTimer();
        closed = true;
        if (!stdoutClosed) {
          lines.close();
        }
        if (!stderrClosed) {
          stderrLines.close();
        }
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        rejectPendingRequests(
          "codexAppServerTransport.close",
          `Codex app-server transport for runtime ${runtimeId} is closed`,
        );
      });
    },
  };
};

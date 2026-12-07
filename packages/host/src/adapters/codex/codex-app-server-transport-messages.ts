import {
  CODEX_APP_SERVER_SERVER_REQUEST_METHOD,
  type CodexAppServerCurrentTimeReadResponse,
  type CodexAppServerJsonObject,
  type CodexAppServerJsonValue,
  type CodexAppServerRequestId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { HostValidationError } from "../../effect/host-errors";
import {
  CodexAppServerRpcError,
  type CodexAppServerProtocolMessage,
  type CodexAppServerRequestResult,
} from "../../ports/codex-app-server-port";
import {
  CODEX_APP_SERVER_SERVER_REQUEST_METHODS,
  type CodexAppServerRequestMethod,
  type CodexAppServerServerNotification,
  type CodexAppServerServerRequest,
  type CodexAppServerServerRequestMethod,
  codexAppServerServerRequestSchema,
  codexAppServerServerNotificationSchema,
} from "../../ports/codex-app-server-protocol";

const MAX_CAPTURED_STDERR_BYTES = 64 * 1024;

const responseIdSchema = z.number();
const methodSchema = z.string();
const serverRequestIdSchema = z.union([z.number(), z.string()]);

export const readCodexMessageRouting = (message: CodexAppServerJsonObject) => {
  const parsedResponseId = responseIdSchema.safeParse(message.id);
  const parsedServerRequestId = serverRequestIdSchema.safeParse(message.id);
  return {
    responseId: parsedResponseId.success ? parsedResponseId.data : null,
    serverRequestId: parsedServerRequestId.success ? parsedServerRequestId.data : null,
    hasMethod: methodSchema.safeParse(message.method).success,
    hasResponse: "result" in message || "error" in message,
  };
};

const isCodexServerRequestMethod = (method: string): method is CodexAppServerServerRequestMethod =>
  CODEX_APP_SERVER_SERVER_REQUEST_METHODS.some((candidate) => candidate === method);

export const resolveAfterQueuedMessages = (
  resolve: (value: CodexAppServerRequestResult) => void,
  value: CodexAppServerRequestResult,
): void => {
  setImmediate(() => resolve(value));
};

export const appendCapturedStderr = (current: string, line: string): string => {
  const next = current.length > 0 ? `${current}\n${line}` : line;
  const encoded = Buffer.from(next, "utf8");
  if (encoded.byteLength <= MAX_CAPTURED_STDERR_BYTES) {
    return next;
  }
  return encoded.subarray(encoded.byteLength - MAX_CAPTURED_STDERR_BYTES).toString("utf8");
};

type SendAutomaticServerResponse = (message: {
  jsonrpc: "2.0";
  id: CodexAppServerRequestId;
  result: CodexAppServerCurrentTimeReadResponse;
}) => Effect.Effect<void, Error>;

export const respondToAutomaticServerRequest = (
  request: CodexAppServerServerRequest,
  sendResponse: SendAutomaticServerResponse,
  failFast: (error: Error) => void,
): boolean => {
  if (request.method !== CODEX_APP_SERVER_SERVER_REQUEST_METHOD.CURRENT_TIME_READ) {
    return false;
  }
  const result: CodexAppServerCurrentTimeReadResponse = {
    currentTimeAt: Math.floor(Date.now() / 1_000),
  };
  Effect.runFork(
    sendResponse({ jsonrpc: "2.0", id: request.id, result }).pipe(
      Effect.catch((error) => Effect.sync(() => failFast(error))),
    ),
  );
  return true;
};

export function parseStreamMessage(
  runtimeId: string,
  message: CodexAppServerJsonObject,
  kind: "notification",
): CodexAppServerServerNotification;
export function parseStreamMessage(
  runtimeId: string,
  message: CodexAppServerJsonObject,
  kind: "server_request",
): CodexAppServerServerRequest;
export function parseStreamMessage(
  runtimeId: string,
  message: CodexAppServerJsonObject,
  kind: "notification" | "server_request",
): CodexAppServerProtocolMessage {
  const parsedMethod = methodSchema.safeParse(message.method);
  if (!parsedMethod.success || parsedMethod.data.trim().length === 0) {
    throw new HostValidationError({
      message: `Codex app-server ${kind} for ${runtimeId} is missing a method`,
      field: "method",
      details: { runtimeId, kind },
    });
  }
  const method = parsedMethod.data;
  if (!("params" in message)) {
    throw new HostValidationError({
      message: `Codex app-server ${kind} for ${runtimeId} is missing params`,
      field: "params",
      details: { runtimeId, kind, method },
    });
  }
  if (kind === "server_request") {
    if (!serverRequestIdSchema.safeParse(message.id).success) {
      throw new HostValidationError({
        message: `Codex app-server server request for ${runtimeId} is missing an id`,
        field: "id",
        details: { runtimeId, kind },
      });
    }
    if (!isCodexServerRequestMethod(method)) {
      throw new HostValidationError({
        message: `Unsupported Codex app-server server request method for ${runtimeId}: ${method}`,
        field: "method",
        details: { runtimeId, kind, method },
      });
    }
    const parsed = codexAppServerServerRequestSchema.safeParse(message);
    if (!parsed.success) {
      throw new HostValidationError({
        message: `Codex app-server ${method} request for ${runtimeId} has invalid params`,
        field: "params",
        cause: parsed.error,
        details: { runtimeId, kind, method },
      });
    }
    return parsed.data;
  }
  if (isCodexServerRequestMethod(method)) {
    throw new HostValidationError({
      message: `Codex app-server server request for ${runtimeId} is missing an id`,
      field: "id",
      details: { runtimeId, kind, method },
    });
  }
  const parsed = codexAppServerServerNotificationSchema.safeParse(message);
  if (!parsed.success) {
    throw new HostValidationError({
      message: `Codex app-server notification for ${runtimeId} has invalid params`,
      field: "params",
      cause: parsed.error,
      details: { runtimeId, kind, method },
    });
  }
  return parsed.data;
}

const isJsonObject = (
  value: CodexAppServerJsonValue | undefined,
): value is CodexAppServerJsonObject =>
  value !== undefined && value !== null && !Array.isArray(value) && value instanceof Object;

const readJsonString = (value: CodexAppServerJsonValue | undefined): string | undefined => {
  const parsed = methodSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** Rewrites `turn.error` on a `turn/completed` notification when `mapError` returns a replacement. */
export const mapCodexTurnCompletedError = (
  notification: CodexAppServerServerNotification,
  mapError: (
    error: CodexAppServerJsonObject,
    status: string | undefined,
    message: string | undefined,
  ) => CodexAppServerJsonObject | null,
): CodexAppServerServerNotification => {
  if (notification.method !== "turn/completed") return notification;
  if (!isJsonObject(notification.params)) return notification;
  const turn = notification.params.turn;
  if (!isJsonObject(turn) || !isJsonObject(turn.error)) return notification;
  const nextError = mapError(
    turn.error,
    readJsonString(turn.status),
    readJsonString(turn.error.message),
  );
  if (nextError === null || nextError === turn.error) return notification;
  return {
    ...notification,
    params: {
      ...notification.params,
      turn: {
        ...turn,
        error: nextError,
      },
    },
  };
};

const redactJsonValue = (
  value: CodexAppServerJsonValue,
  redact: (text: string) => string,
): CodexAppServerJsonValue => {
  if (
    value === null ||
    value === true ||
    value === false ||
    Number(value) === value ||
    Number.isNaN(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((entry) => {
      const updated = redactJsonValue(entry, redact);
      if (updated !== entry) changed = true;
      return updated;
    });
    return changed ? next : value;
  }
  if (isJsonObject(value)) return redactJsonObject(value, redact);
  return redact(String(value));
};

export const redactJsonObject = (
  value: CodexAppServerJsonObject,
  redact: (text: string) => string,
): CodexAppServerJsonObject => {
  let changed = false;
  const next: CodexAppServerJsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    const updated = redactJsonValue(entry, redact);
    if (updated !== entry) changed = true;
    next[key] = updated;
  }
  return changed ? next : value;
};

const codexRpcErrorSchema = z
  .object({ code: z.number().int(), message: z.string() })
  .catchall(z.json());

export const parseCodexRpcError = (
  runtimeId: string,
  id: number,
  method: CodexAppServerRequestMethod,
  rawError: CodexAppServerJsonObject[string],
  redact: (text: string) => string,
):
  | HostValidationError<{
      runtimeId: string;
      id: number;
      method: CodexAppServerRequestMethod;
    }>
  | CodexAppServerRpcError => {
  const scrubbedRaw = rawError === undefined ? rawError : redactJsonValue(rawError, redact);
  const error = codexRpcErrorSchema.safeParse(scrubbedRaw);
  if (!error.success) {
    return new HostValidationError({
      message: `Codex app-server response ${id} for runtime ${runtimeId} has an invalid RPC error`,
      field: "error",
      cause: redactError(error.error, redact),
      details: { runtimeId, id, method },
    });
  }
  const scrubbedData = redactJsonObject(error.data, redact);
  const message = redact(error.data.message);
  return new CodexAppServerRpcError({
    operation: `codexAppServerTransport.request.${method}`,
    message: `Codex app-server request ${method} failed for runtime ${runtimeId}: ${message}`,
    cause: { ...scrubbedData, message },
    details: { runtimeId, method },
  });
};

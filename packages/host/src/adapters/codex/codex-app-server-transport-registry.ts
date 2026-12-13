import { randomUUID } from "node:crypto";
import {
  parseCodexAppServerClientRequest,
  parseCodexAppServerRequestResult,
  type CodexAppServerClientRequestMap,
  type CodexAppServerRequestMethod,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostInvariantError,
  HostResourceError,
  type HostResourceErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import type {
  CodexAppServerPort,
  CodexAppServerRequestResult,
  CodexAppServerRespondInput,
} from "../../ports/codex-app-server-port";
import type { CodexAppServerClientRequest } from "../../ports/codex-app-server-protocol";
import { CodexSessionHistoryError } from "../../ports/codex-session-history-error";
import type { CodexSessionHistoryPort } from "../../ports/codex-session-history-port";
import {
  parseLoadedThreadListResponse,
  parseThreadListResponse,
  parseThreadTurnsListResponse,
} from "./codex-app-server-response-parsers";
import type { CodexAppServerTransportError } from "./codex-app-server-transport-types";

type CodexAppServerTransportRegistryError =
  | CodexAppServerTransportError
  | HostResourceErrorAggregate;

export type CodexAppServerTransport = {
  request(
    input: CodexAppServerClientRequest,
    onResponse?: () => void,
  ): Effect.Effect<CodexAppServerRequestResult, CodexAppServerTransportError>;
  respond(
    input: Omit<CodexAppServerRespondInput, "runtimeId">,
  ): Effect.Effect<void, CodexAppServerTransportError>;
};

export type CodexAppServerTransportRegistry = CodexAppServerPort &
  CodexSessionHistoryPort & {
    registerTransport(runtimeId: string, transport: CodexAppServerTransport): void;
    unregisterTransport(runtimeId: string): void;
  };

type CodexAppServerRequestInputFor<Method extends CodexAppServerRequestMethod> = {
  runtimeId: string;
  method: Method;
  params: CodexAppServerClientRequestMap[Method]["params"];
};

export const createCodexAppServerTransportRegistry = (): CodexAppServerTransportRegistry => {
  const transports = new Map<string, CodexAppServerTransport>();
  const requireTransport = (runtimeId: string) =>
    Effect.gen(function* () {
      const transport = transports.get(runtimeId);
      if (!transport) {
        return yield* Effect.fail(
          new HostResourceError({
            resource: "codexAppServerTransport",
            operation: "codexAppServer.requireTransport",
            message: `Codex app-server transport not found for runtime ${runtimeId}`,
            details: { runtimeId },
          }),
        );
      }
      return transport;
    });
  const requestJson = <Method extends CodexAppServerRequestMethod>(
    input: CodexAppServerRequestInputFor<Method>,
    onResponse?: () => void,
  ): Effect.Effect<
    CodexAppServerClientRequestMap[Method]["result"],
    CodexAppServerTransportRegistryError
  > =>
    Effect.gen(function* () {
      const transport = yield* requireTransport(input.runtimeId);
      const request = parseCodexAppServerClientRequest({
        method: input.method,
        params: input.params,
      });
      const result = yield* transport.request(request, onResponse);
      return parseCodexAppServerRequestResult(input.method, result);
    });

  return {
    registerTransport(runtimeId, transport) {
      if (transports.has(runtimeId)) {
        throw new HostInvariantError({
          invariant: "codex_app_server_transport_unique",
          message: `Codex app-server transport already registered for runtime ${runtimeId}`,
          details: { runtimeId },
        });
      }
      transports.set(runtimeId, transport);
    },
    unregisterTransport(runtimeId) {
      transports.delete(runtimeId);
    },
    request(input, onResponse) {
      return requestJson(input, onResponse);
    },
    listLoadedThreads({ runtimeId, cursor, limit }) {
      return Effect.gen(function* () {
        const payload = yield* requestJson({
          runtimeId,
          method: "thread/loaded/list",
          params: { cursor, limit },
        });
        return yield* Effect.try({
          try: () => parseLoadedThreadListResponse(payload),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
              details: { method: "thread/loaded/list", runtimeId },
            }),
        });
      });
    },
    listThreads({ runtimeId, cursor, limit }) {
      return Effect.gen(function* () {
        const payload = yield* requestJson({
          runtimeId,
          method: "thread/list",
          params: { cursor, limit },
        });
        return yield* Effect.try({
          try: () => parseThreadListResponse(payload),
          catch: (cause) =>
            new HostValidationError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
              details: { method: "thread/list", runtimeId },
            }),
        });
      });
    },
    listThreadTurns({ runtimeId, threadId, cursor, limit, sortDirection, itemsView }) {
      const method = "thread/turns/list";
      const toFailure = (
        code: "invalid_runtime_response" | "request_failed",
        cause: unknown,
      ): CodexSessionHistoryError => {
        const detail = cause instanceof Error ? cause.message : String(cause);
        return new CodexSessionHistoryError({
          message: detail,
          runtimeId,
          threadId,
          cause,
          failure: {
            code,
            summary:
              code === "invalid_runtime_response"
                ? "Codex returned invalid conversation history."
                : "Codex conversation history could not be loaded.",
            detail,
            diagnosticId: randomUUID(),
            method,
            pageCursor: cursor ?? null,
          },
        });
      };

      return requestJson({
        runtimeId,
        method,
        params: { threadId, cursor, limit, sortDirection, itemsView },
      }).pipe(
        Effect.mapError((cause) => toFailure("request_failed", cause)),
        Effect.flatMap((payload) =>
          Effect.try({
            try: () => parseThreadTurnsListResponse(payload),
            catch: (cause) => toFailure("invalid_runtime_response", cause),
          }),
        ),
      );
    },
    respond({ runtimeId, requestId, result, error }) {
      return Effect.gen(function* () {
        const transport = yield* requireTransport(runtimeId);
        const response = { requestId };
        if (result !== undefined && error !== undefined) {
          yield* transport.respond({ ...response, result, error });
        } else if (result !== undefined) {
          yield* transport.respond({ ...response, result });
        } else if (error !== undefined) {
          yield* transport.respond({ ...response, error });
        } else {
          yield* transport.respond(response);
        }
      });
    },
  };
};

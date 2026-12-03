import { ODT_WORKFLOW_DESIGNER_EDIT_TOOL_NAMES } from "@openducktor/contracts";
import { Effect } from "effect";
import type { IncomingMessage } from "node:http";
import type { JSONType } from "zod";
import { HostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import { parseJson } from "../../effect/json";

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const HTML_PREVIEW_MAX_BODY_BYTES = 2 * 1024 * 1024;
const ARTIFACT_MAX_BODY_BYTES = 16 * 1024 * 1024;
/** A workflow edit batch or a full prompt template can be large. */
const WORKFLOW_EDIT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const WORKFLOW_EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(
  ODT_WORKFLOW_DESIGNER_EDIT_TOOL_NAMES,
);

const maxBodyBytesForCommand = (command: string): number => {
  if (command === "odt_set_task_artifact") return ARTIFACT_MAX_BODY_BYTES;
  if (command === "odt_publish_html") return HTML_PREVIEW_MAX_BODY_BYTES;
  if (WORKFLOW_EDIT_TOOL_NAMES.has(command)) return WORKFLOW_EDIT_MAX_BODY_BYTES;
  return DEFAULT_MAX_BODY_BYTES;
};

const errorMessage = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() ? cause.message : String(cause);

export const readMcpBridgeRequestBody = (
  request: IncomingMessage,
  command: string,
): Effect.Effect<JSONType, HostOperationErrorAggregate> =>
  Effect.callback<JSONType, HostOperationErrorAggregate>((resume, signal) => {
    const maxBodyBytes = maxBodyBytesForCommand(command);
    let body = "";
    let receivedBytes = 0;
    let settled = false;
    const finish = (effect: Effect.Effect<JSONType, HostOperationErrorAggregate>): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", abort);
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("error", onError);
      resume(effect);
    };
    const abort = (): void => {
      finish(
        Effect.fail(
          new HostOperationError({
            operation: "mcpHostBridge.readRequestBody",
            message: "MCP host bridge request body read was aborted.",
          }),
        ),
      );
      request.destroy();
    };
    const onData = (chunk: string): void => {
      receivedBytes += Buffer.byteLength(chunk);
      if (receivedBytes > maxBodyBytes) {
        finish(
          Effect.fail(
            new HostOperationError({
              operation: "mcpHostBridge.readRequestBody",
              message: `MCP host bridge request body exceeds ${maxBodyBytes / (1024 * 1024)} MiB. Reduce the request content.`,
              details: { maxBodyBytes },
            }),
          ),
        );
        request.resume();
        return;
      }
      body += chunk;
    };
    const onEnd = (): void => {
      if (!body.trim()) {
        finish(Effect.succeed({}));
        return;
      }
      finish(
        Effect.try({
          try: () => parseJson(body),
          catch: (cause) =>
            new HostOperationError({
              operation: "mcpHostBridge.readRequestBody",
              message: `Invalid JSON request body: ${cause instanceof Error ? cause.message : cause}`,
              cause,
            }),
        }),
      );
    };
    const onError = (error: Error): void =>
      finish(
        Effect.fail(
          new HostOperationError({
            operation: "mcpHostBridge.readRequestBody",
            message: errorMessage(error),
            cause: error,
          }),
        ),
      );

    request.setEncoding("utf8");
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    request.on("data", onData);
    request.on("end", onEnd);
    request.on("error", onError);
  });

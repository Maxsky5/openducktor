import { type OdtToolErrorPayload, odtToolErrorCodeSchema } from "@openducktor/contracts";
import { z } from "zod";
import {
  BrowserServiceError,
  browserServiceErrorToFailure,
} from "../../application/browser/browser-service-error";
import type {
  OdtMcpBrowserBridgeError,
  OdtMcpSessionToolsError,
} from "../../application/mcp/odt-mcp-bridge-service";
import {
  type OdtWorkflowsBridgeError,
  OdtWorkflowsInputError,
} from "../../application/mcp/workflows/odt-workflows-bridge-service";
import { HostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";

export type McpHostBridgeError =
  | OdtMcpBrowserBridgeError
  | OdtMcpSessionToolsError
  | OdtWorkflowsBridgeError;

const errorDetailsSchema = z.record(z.string(), z.json());

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() ? cause.message : String(cause);

export const toMcpHostBridgeError = (
  cause: unknown,
  operation: string,
): HostOperationErrorAggregate =>
  cause instanceof HostOperationError
    ? cause
    : new HostOperationError({
        operation,
        message: errorMessage(cause),
        cause,
      });

/** The agent reads the message. `details.browserFailure` keeps the browser failure code. */
const browserErrorPayload = (cause: BrowserServiceError): OdtToolErrorPayload => ({
  ok: false,
  error: {
    code: "ODT_TOOL_EXECUTION_ERROR",
    message: cause.message,
    details: errorDetailsSchema.parse({ browserFailure: browserServiceErrorToFailure(cause) }),
  },
});

/** The agent reads the message and the issues, each with the path of a bad input field. */
const inputErrorPayload = (cause: OdtWorkflowsInputError): OdtToolErrorPayload => ({
  ok: false,
  error: {
    code: cause.code,
    message: cause.message,
    details: { ...cause.details },
    issues: cause.issues.map((issue) => ({ ...issue, path: [...issue.path] })),
  },
});

export const bridgeErrorPayload = (
  cause: McpHostBridgeError | null,
  message: string,
): OdtToolErrorPayload => {
  if (cause instanceof BrowserServiceError) {
    return browserErrorPayload(cause);
  }
  if (cause instanceof OdtWorkflowsInputError) {
    return inputErrorPayload(cause);
  }
  const parsedCode = cause && "code" in cause ? odtToolErrorCodeSchema.safeParse(cause.code) : null;
  const code = parsedCode?.success ? parsedCode.data : "ODT_HOST_BRIDGE_ERROR";
  const rawDetails = cause && "details" in cause ? cause.details : undefined;

  if (rawDetails !== undefined) {
    const details = errorDetailsSchema.parse(rawDetails);
    return {
      ok: false,
      error: { code, message, details },
    };
  }

  return {
    ok: false,
    error: { code, message },
  };
};

export const bridgeMessagePayload = (message: string): OdtToolErrorPayload =>
  bridgeErrorPayload(null, message);

import type { Effect } from "effect";
import type { CodexAppServerRuntimeStreamEvent } from "@openducktor/contracts";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  type HostResourceErrorAggregate,
  type HostValidationErrorAggregate,
} from "../effect/host-errors";
import type {
  CodexAppServerClientRequest,
  CodexAppServerProtocolMessage,
  CodexAppServerRequestId,
  CodexAppServerRequestMethod,
  CodexAppServerRequestResult,
  CodexAppServerRespondError,
  CodexAppServerRespondResult,
} from "./codex-app-server-protocol";

/** Codex answered the request with a JSON-RPC error, so it did not run the request. */
export class CodexAppServerRpcError extends HostOperationError<{
  runtimeId: string;
  method: CodexAppServerRequestMethod;
}> {}

/**
 * The Codex app-server process closed. `stderr` holds what it wrote, which often names the cause,
 * and `exit` tells how it stopped.
 */
export class CodexAppServerClosedError extends HostOperationError<{
  runtimeId: string;
  stderr: string;
  exit: string;
}> {}

export type CodexAppServerError =
  | HostOperationErrorAggregate
  | HostResourceErrorAggregate
  | HostValidationErrorAggregate;

export type {
  CodexAppServerProtocolMessage,
  CodexAppServerRequestMethod,
  CodexAppServerRequestResult,
};

type CodexAppServerRequestInput = { runtimeId: string } & CodexAppServerClientRequest;
export type CodexAppServerRespondInput = {
  onIssued?: (() => void) | undefined;
  runtimeId: string;
  requestId: CodexAppServerRequestId;
  result?: CodexAppServerRespondResult;
  error?: CodexAppServerRespondError;
};
export type CodexSessionStatus = "active" | "idle" | "notLoaded" | "systemError";
export type CodexAppServerStreamEvent = CodexAppServerRuntimeStreamEvent;
export type CodexAppServerPort = {
  request(
    input: CodexAppServerRequestInput,
    onResponse?: () => void,
  ): Effect.Effect<CodexAppServerRequestResult, CodexAppServerError>;
  respond(input: CodexAppServerRespondInput): Effect.Effect<void, CodexAppServerError>;
};

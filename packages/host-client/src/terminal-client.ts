import {
  type HostCommandResult,
  type TerminalCloseRequest,
  type TerminalCloseResponse,
  type TerminalCreateRequest,
  type TerminalCreateResponse,
  type TerminalFailure,
  type TerminalListRequest,
  type TerminalListResponse,
  type TerminalPreparePathInputRequest,
  type TerminalPreparePathInputResponse,
  type TerminalRunActionRequest,
  type TerminalRestartRequest,
  type TerminalRestartResponse,
  terminalRestartRequestSchema,
  terminalCloseRequestSchema,
  terminalCreateRequestSchema,
  terminalListRequestSchema,
  terminalPreparePathInputRequestSchema,
  terminalRunActionRequestSchema,
} from "@openducktor/contracts";
import { HostInvokeError, type HostCommandInvoke } from "./invoke-utils";

type TerminalRequest =
  | TerminalCreateRequest
  | TerminalListRequest
  | TerminalPreparePathInputRequest
  | TerminalCloseRequest
  | TerminalRunActionRequest
  | TerminalRestartRequest;

export class HostTerminalClientError extends Error {
  readonly code: TerminalFailure["code"];
  readonly failure: TerminalFailure;
  override readonly cause: unknown;

  constructor(failure: TerminalFailure, cause: unknown) {
    super(failure.message);
    this.name = "HostTerminalClientError";
    this.code = failure.code;
    this.failure = failure;
    this.cause = cause;
  }
}

export class HostTerminalClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  private async invoke<
    Command extends
      | "terminal_create"
      | "terminal_list"
      | "terminal_prepare_path_input"
      | "terminal_restart"
      | "terminal_close"
      | "terminal_run_action",
  >(command: Command, request: TerminalRequest): Promise<HostCommandResult<Command>> {
    try {
      return await this.invokeFn(command, request);
    } catch (cause) {
      if (cause instanceof HostInvokeError && cause.failure?.kind === "terminal") {
        throw new HostTerminalClientError(cause.failure.terminalFailure, cause);
      }
      throw cause;
    }
  }

  async terminalCreate(input: TerminalCreateRequest): Promise<TerminalCreateResponse> {
    const request = terminalCreateRequestSchema.parse(input);
    return this.invoke("terminal_create", request);
  }

  async terminalRunAction(input: TerminalRunActionRequest): Promise<TerminalCreateResponse> {
    const request = terminalRunActionRequestSchema.parse(input);
    return this.invoke("terminal_run_action", request);
  }

  async terminalList(input: TerminalListRequest): Promise<TerminalListResponse> {
    const request = terminalListRequestSchema.parse(input);
    return this.invoke("terminal_list", request);
  }

  async terminalPreparePathInput(
    input: TerminalPreparePathInputRequest,
  ): Promise<TerminalPreparePathInputResponse> {
    const request = terminalPreparePathInputRequestSchema.parse(input);
    return this.invoke("terminal_prepare_path_input", request);
  }

  async terminalRestart(input: TerminalRestartRequest): Promise<TerminalRestartResponse> {
    const request = terminalRestartRequestSchema.parse(input);
    return this.invoke("terminal_restart", request);
  }

  async terminalClose(input: TerminalCloseRequest): Promise<TerminalCloseResponse> {
    const request = terminalCloseRequestSchema.parse(input);
    return this.invoke("terminal_close", request);
  }
}

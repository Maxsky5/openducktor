import type {
  FailedBackgroundOperation,
  HostCommandArgs,
  HostCommandInput,
  HostCommandName,
  HostCommandResult,
  HostErrorDetails,
  HostInvokeFailure,
} from "@openducktor/contracts";
import type { z } from "zod";

export class HostInvokeError extends Error {
  override readonly cause: unknown;

  constructor(
    message: string,
    readonly failure: HostInvokeFailure | null = null,
    cause?: unknown,
    readonly operationProgress?: FailedBackgroundOperation,
    /** The structured details of an expected host error, such as a stale workflow draft. */
    readonly details: HostErrorDetails | null = null,
  ) {
    super(message);
    this.name = "HostInvokeError";
    this.cause = cause;
  }
}

export type InvokeOptions = {
  /** Aborting drops the request at once. The host may still run an accepted command. */
  signal?: AbortSignal;
  /** Refuse the request before dispatch if the open channel belongs to a different host instance. */
  expectedHostEpoch?: string;
};

export type BackgroundOperationInvocation = Pick<InvokeOptions, "expectedHostEpoch"> & {
  operationId: string;
};

/** Runs a host command on a transport and reads its result with `resultSchema`. */
export type InvokeFn = <Result>(
  command: HostCommandName,
  args: HostCommandArgs,
  resultSchema: z.ZodType<Result>,
  options?: InvokeOptions,
) => Promise<Result>;

/**
 * Runs a host command and reads its result with its schema in `HOST_COMMAND_RESULT_SCHEMAS`. The
 * host client methods use this form, so each command has one result contract.
 */
export type HostCommandInvoke = <Command extends HostCommandName>(
  command: Command,
  args: HostCommandInput<Command>,
  options?: InvokeOptions,
) => Promise<HostCommandResult<Command>>;

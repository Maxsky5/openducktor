import {
  isHostReadCommand,
  remoteFailure,
  type HostCommandInputRecord,
} from "@openducktor/contracts";
import {
  voidOperationResultSchema,
  type RunnerChannelRequest,
  type RunnerLinkOperationSchema,
} from "@openducktor/contracts/runner-link";
import { HostChannelRequestError } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import { Cause, Effect, Exit } from "effect";
import { z, type JSONType } from "zod";
import { errorMessage, HostValidationError, runnerOperationError } from "../../effect/host-errors";
import type {
  HostChannelReply,
  RunnerLinkRequester,
  RunnerLinkResponder,
} from "../../ports/runner-link-channel-port";
import { decodeRunnerLinkError, encodeRunnerLinkError } from "./runner-link-error-codec";

type OperationRegistry = Record<string, RunnerLinkOperationSchema>;

/** The schema of an operation that the caller checked with `hasOperation`. */
const schemaOf = <Registry extends OperationRegistry>(
  registry: Registry,
  name: Extract<keyof Registry, string>,
): Registry[typeof name] => {
  // SAFETY: `name` is a key of the registry, and every key has a schema.
  return registry[name] as Registry[typeof name];
};

/**
 * A result that can hold readonly arrays in its first levels. The responder encodes them as other
 * arrays.
 */
type ReadonlyResult<Result, Depth extends unknown[] = []> = Depth["length"] extends 3
  ? Result
  : Result extends object
    ? { readonly [Key in keyof Result]: ReadonlyResult<Result[Key], [...Depth, unknown]> }
    : Result;

/**
 * The success of a handler. A handler of an operation without a result can return `void`:
 * the responder sends `null` for it.
 */
type HandlerResult<Result> = [Result] extends [null] ? void | null : ReadonlyResult<Result>;

/** The event of an operation, or `never` for an operation without events. */
export type OperationEvent<
  Schema extends RunnerLinkOperationSchema,
  Side extends "in" | "out",
> = Schema extends { event: infer Event extends z.ZodType }
  ? Side extends "in"
    ? z.input<Event>
    : z.output<Event>
  : never;

/**
 * Runs the operations of a registry on the receiving end of a runner link. A handler of an
 * operation with events gets `emit`, or undefined when the caller reads no events.
 */
export type OperationHandlers<Registry extends OperationRegistry> = {
  [Name in keyof Registry]: (
    input: z.output<Registry[Name]["input"]>,
    signal: AbortSignal,
    emit: ((event: OperationEvent<Registry[Name], "in">) => void) | undefined,
  ) => Effect.Effect<HandlerResult<z.input<Registry[Name]["result"]>>, Error>;
};

const failureReply = (cause: unknown): HostChannelReply => ({
  error: { kind: "host", response: encodeRunnerLinkError(cause) },
});

/** True when the receiving end knows the operation. */
const hasOperation = <Registry extends OperationRegistry>(
  registry: Registry,
  name: string,
): name is Extract<keyof Registry, string> => Object.hasOwn(registry, name);

/**
 * Reads the input of a request of the runner link with `readWire`: it drops an input field that
 * this end does not know, and it refuses an input with a value that this end does not know.
 * `name` is the operation or the command of the request.
 */
export const readLinkInput = <Schema extends z.ZodType>(
  schema: Schema,
  args: HostCommandInputRecord,
  name: string,
): z.output<Schema> => {
  // SAFETY: the end read `args` from the JSON header of a request frame.
  const read = readWire(schema, args as JSONType);
  // A list item with a newer value is part of the request, so the input does not drop it.
  if (read.status === "newer" || (read.status === "read" && read.dropped))
    throw new HostValidationError({
      field: "input",
      message: `The runner link sent input for ${name} with a value that this OpenDucktor version does not know. Update the server and the runner to the same OpenDucktor version.`,
    });
  if (read.status === "invalid")
    throw new HostValidationError({
      field: "input",
      message: `The runner link sent invalid input for ${name}: ${z.prettifyError(read.error)}`,
      cause: read.error,
    });
  return read.data;
};

/**
 * Runs one `invoke` request of an operation: it reads the input with `readWire`, runs its handler,
 * and returns the result or the typed error. The read drops an input field that this end does not
 * know, and it refuses an input with a value that this end does not know.
 */
type RunOperation = <A>(
  name: string,
  input: HostCommandInputRecord,
  operation: Effect.Effect<A, Error>,
) => Effect.Effect<A, Error>;
const invokeOperation = async <Registry extends OperationRegistry>(
  registry: Registry,
  handlers: OperationHandlers<Registry>,
  name: Extract<keyof Registry, string>,
  args: HostCommandInputRecord,
  signal: AbortSignal,
  emit: ((event: JSONType) => void) | undefined,
  run?: RunOperation,
): Promise<HostChannelReply> => {
  const schema = schemaOf(registry, name);
  let input: z.output<Registry[typeof name]["input"]>;
  try {
    // SAFETY: the input schema of the operation reads `args`.
    input = readLinkInput(schema.input, args, name) as typeof input;
  } catch (cause) {
    return failureReply(cause);
  }
  // An operation without an event schema emits nothing.
  const operationEmit =
    schema.event === undefined || emit === undefined
      ? undefined
      : (event: OperationEvent<Registry[typeof name], "in">) =>
          // SAFETY: the event schema of the operation describes a JSON value.
          emit(event as JSONType);
  const operation = Effect.suspend(() => handlers[name](input, signal, operationEmit));
  const exit = await Effect.runPromiseExit(run ? run(name, args, operation) : operation, {
    signal,
  });
  if (Exit.isSuccess(exit)) {
    // A `void` handler can end with any value, so an operation without a result always sends null.
    if (schema.result === voidOperationResultSchema) return { result: null };
    return { result: exit.value ?? null };
  }
  return failureReply(Cause.squash(exit.cause));
};

/** The reply to a command that this end of the runner link does not run. */
export const refuseUnknownCommand = (command: string): Promise<HostChannelReply> =>
  Promise.resolve({
    error: {
      kind: "refused",
      failure: remoteFailure(
        "function_unavailable",
        `This end of the runner link does not know ${command}.`,
        "Update the server and the runner to the same OpenDucktor version.",
      ),
    },
  });

/**
 * The responder of one end of a runner link. It runs the operations of `registry` with `handlers`,
 * and sends each other command to `fallback`.
 * A cancel stops an operation that its schema marks `cancellable`, and a relayed client command
 * that only reads the host.
 */
export const operationResponder = <Registry extends OperationRegistry>(
  registry: Registry,
  handlers: OperationHandlers<Registry>,
  fallback: (
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
  ) => Promise<HostChannelReply>,
  run?: RunOperation,
): RunnerLinkResponder => ({
  invoke: (command, args, signal, emit) =>
    hasOperation(registry, command)
      ? invokeOperation(registry, handlers, command, args, signal, emit, run)
      : fallback(command, args, signal),
  isCancellable: (command) =>
    hasOperation(registry, command)
      ? schemaOf(registry, command).cancellable === true
      : isHostReadCommand(command),
});

/**
 * Sends one `invoke` request of the runner link. A failure is the typed error of the other end
 * when this build knows its class, else `RunnerOperationError` with the error response of the
 * other end. A refusal, a closed link, and a throw of `onEvent` give a `RunnerOperationError`
 * with their message.
 */
export const requestOverLink = (
  requester: RunnerLinkRequester,
  request: Extract<RunnerChannelRequest, { method: "invoke" }>,
  onEvent?: ((event: JSONType) => void) | undefined,
  onRequestId?: (id: number) => void,
): Effect.Effect<JSONType, Error> =>
  Effect.tryPromise({
    try: (signal) =>
      requester.request(request, { signal, onEvent, ...(onRequestId && { onRequestId }) }),
    catch: (cause) =>
      cause instanceof HostChannelRequestError && cause.error.kind === "host"
        ? decodeRunnerLinkError(request.command, cause.error.response)
        : runnerOperationError(request.command, { message: errorMessage(cause) }),
  });

/**
 * Calls one operation of the other end and reads its result with `readWire`. With `onEvent`, it
 * asks for the events of the call and reads each one with the event schema of the operation. It
 * skips an event of a newer end that this build does not know.
 */
export const callOperation = <
  Registry extends OperationRegistry,
  Name extends Extract<keyof Registry, string>,
>(
  registry: Registry,
  requester: RunnerLinkRequester,
  name: Name,
  input: HostCommandInputRecord,
  onEvent?: ((event: OperationEvent<Registry[Name], "out">) => void) | undefined,
  onSend?: (() => void) | undefined,
): Effect.Effect<z.output<Registry[Name]["result"]>, Error> => {
  const schema = schemaOf(registry, name);
  const eventSchema = schema.event;
  const readEvent =
    onEvent === undefined || eventSchema === undefined
      ? undefined
      : (raw: JSONType) => {
          const read = readWire(eventSchema, raw);
          if (read.status === "newer") return;
          if (read.status === "invalid")
            throw new Error(
              `The runner link sent an event of ${name} that this build cannot read.`,
              {
                cause: read.error,
              },
            );
          // SAFETY: the event schema of the operation read the value.
          onEvent(read.data as OperationEvent<Registry[Name], "out">);
        };
  const request: Extract<RunnerChannelRequest, { method: "invoke" }> = {
    method: "invoke",
    command: name,
    args: input,
  };
  // The other end sends events only when the caller reads them.
  if (readEvent !== undefined) request.events = true;
  return requestOverLink(requester, request, readEvent, onSend).pipe(
    Effect.flatMap((raw) => {
      const read = readWire(schema.result, raw);
      if (read.status === "read") {
        // SAFETY: the result schema of the operation read the value.
        const result = read.data as z.output<Registry[Name]["result"]>;
        return Effect.succeed(result);
      }
      return Effect.fail(
        runnerOperationError(name, { message: "The runner link sent an unreadable result." }),
      );
    }),
  );
};

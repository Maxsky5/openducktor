import type {
  RunnerOperationEvent,
  RunnerOperationInput,
  RunnerOperationName,
  RunnerOperationResult,
  ServerRequestEvent,
  ServerRequestInput,
  ServerRequestName,
  ServerRequestResult,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  HostResourceError,
  keepOr,
  keepOrWrap,
  type ErrorOf,
  type HostOperationErrorAggregate,
  type HostResourceErrorAggregate,
} from "../../effect/host-errors";
import type { LinkErrorClass } from "../../interface/runner-link/runner-link-error-codec";
import type { RunnerPort } from "../../ports/runner-port";
import type { ServerRequestPort } from "../../ports/server-request-port";

/** The error classes that a call keeps. The codec rebuilds each one on this end of the link. */
type LinkErrors = readonly LinkErrorClass[];

/** A failure of a call: an error of `Classes`, or the operation error of the call. */
type LinkFailure<Classes extends LinkErrors> = ErrorOf<Classes> | HostOperationErrorAggregate;

// A failure keeps the error of the other end when it is one of `errors`. Another failure, such as
// a broken link, becomes a `HostOperationError` of the call, with the failure as its cause.

/** A failed call that needs a runtime of the other end reports that the runtime is unavailable. */
export const toUnavailable = (operation: string, failure: Error): HostResourceErrorAggregate =>
  keepOr(
    HostResourceError,
    (cause) =>
      new HostResourceError({ resource: "runtime", operation, message: cause.message, cause }),
  )(failure);

/** Calls the operations of a runner. */
export const runnerCaller = <const Classes extends LinkErrors>(
  port: Pick<RunnerPort, "invoke">,
  errors: Classes,
) => {
  const narrow = keepOrWrap(errors);
  return <Name extends RunnerOperationName>(
    name: Name,
    input: RunnerOperationInput<Name>,
    onEvent?: (event: RunnerOperationEvent<Name>) => void,
  ): Effect.Effect<RunnerOperationResult<Name>, LinkFailure<Classes>> =>
    port.invoke(name, input, { onEvent }).pipe(Effect.mapError((failure) => narrow(name, failure)));
};

/** Calls the requests of a server. */
export const serverCaller = <const Classes extends LinkErrors>(
  port: ServerRequestPort,
  errors: Classes,
) => {
  const narrow = keepOrWrap(errors);
  return <Name extends ServerRequestName>(
    name: Name,
    input: ServerRequestInput<Name>,
    onEvent?: (event: ServerRequestEvent<Name>) => void,
  ): Effect.Effect<ServerRequestResult<Name>, LinkFailure<Classes>> =>
    port
      .request(name, input, { onEvent })
      .pipe(Effect.mapError((failure) => narrow(name, failure)));
};

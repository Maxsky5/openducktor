import {
  HostInvokeError,
  type HostUnreachableError,
  isHostUnreachableError,
} from "@openducktor/host-client";
import { RemoteConnectionError, RemoteReplyTooLargeError } from "@openducktor/host-client/remote";

/** The title of an item whose command result the connection lost. */
export const RESULT_UNKNOWN_TITLE = "Result not confirmed";

/** An unavailable machine cannot prevent recovery of another runner on the same host. */
export function unavailableRunnerId(cause: unknown) {
  if (!(cause instanceof HostInvokeError) || cause.failure?.kind !== "runner") return null;
  const { kind, runnerId } = cause.failure.runnerFailure;
  return [
    "runner_offline",
    "runner_revoked",
    "runner_recovering",
    "runner_unknown",
    "checkout_missing",
  ].includes(kind)
    ? runnerId
    : null;
}

export const runnerUnavailableFor = (cause: unknown, runnerId: string) =>
  unavailableRunnerId(cause) === runnerId;

/**
 * True when the connection lost the result of a command. The host may have run it, so the client
 * reads the current host state and never sends the command again on its own.
 */
export function unknownOutcomeDetails(cause: unknown) {
  if (cause instanceof RemoteConnectionError && cause.failure.code === "outcome_unknown")
    return cause.failure;
  if (
    cause instanceof HostInvokeError &&
    cause.failure?.kind === "runner" &&
    cause.failure.runnerFailure.kind === "outcome_unknown"
  )
    return cause.failure.runnerFailure;
  return undefined;
}

export const isOutcomeUnknown = (cause: unknown) => unknownOutcomeDetails(cause) !== undefined;

/**
 * True when the host connection failed, not the work itself: a local request did not reach the
 * host, or the remote connection failed. The connection state shows the failure, and the reconnect
 * reads the active views again, so a view does not report it twice. A reply that is too large
 * fails only its own read, so its view reports it.
 */
export const isConnectionFailure = (
  cause: unknown,
): cause is HostUnreachableError | RemoteConnectionError =>
  isHostUnreachableError(cause) ||
  (cause instanceof RemoteConnectionError && !(cause instanceof RemoteReplyTooLargeError));

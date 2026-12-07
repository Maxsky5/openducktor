import { AgentRuntimeQueryError, InterruptedTurnResumeError } from "@openducktor/core";
import { z } from "zod";
import {
  type HostErrorDetails,
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../effect/host-errors";
import type { RuntimeProfileSecretMap } from "../../ports/runtime-profile-secret-store-port";

export type SecretRedactor = (text: string) => string;

const stringSchema = z.string();

/** Replaces every non-empty secret value of a profile with `[REDACTED]`. */
export const createSecretRedactor = (secrets: RuntimeProfileSecretMap): SecretRedactor => {
  const values = [...new Set(Object.values(secrets).filter((value) => value.length > 0))].sort(
    (left, right) => right.length - left.length,
  );
  if (values.length === 0) return (text) => text;
  return (text: string): string => {
    let result = text;
    for (const secret of values) {
      if (result.includes(secret)) {
        result = result.replaceAll(secret, "[REDACTED]");
      }
    }
    return result;
  };
};

/**
 * Returns an Error whose message, stack, details strings, and nested cause chain are redacted of
 * profile secrets, preserving typed host and runtime query error subclasses.
 */
export const redactError = (cause: unknown, redact: SecretRedactor): Error => {
  const redactCause = (cause: unknown, seen: WeakSet<object>) => {
    if (cause instanceof Error) return clone(cause, seen);
    const parsed = stringSchema.safeParse(cause);
    if (parsed.success) {
      const redacted = redact(parsed.data);
      return redacted === parsed.data ? cause : redacted;
    }
    if (cause !== null && cause !== undefined && cause instanceof Object) {
      return redactValue(cause, seen);
    }
    const raw = String(cause);
    const redacted = redact(raw);
    return redacted === raw ? cause : new Error(redacted);
  };

  const redactValue = <Value>(cause: Value, seen: WeakSet<object>): Value => {
    if (cause instanceof Error) {
      // SAFETY: `clone` returns an `Error` instance matching the input `Error` value type.
      return clone(cause, seen) as Value;
    }
    const parsedString = stringSchema.safeParse(cause);
    if (parsedString.success) {
      // SAFETY: `parsedString.success` narrows `cause` to a string and `redact` returns a string.
      return redact(parsedString.data) as Value;
    }
    if (Array.isArray(cause)) {
      if (seen.has(cause)) return cause;
      seen.add(cause);
      let changed = false;
      const next = cause.map((entry) => {
        const updated = redactValue(entry, seen);
        if (updated !== entry) changed = true;
        return updated;
      });
      // SAFETY: `next` preserves the array element structure with only string/error values redacted.
      return (changed ? next : cause) as Value;
    }
    if (cause !== null && cause !== undefined && cause instanceof Object) {
      const prototype = Object.getPrototypeOf(cause);
      if (prototype === Object.prototype || prototype === null) {
        if (seen.has(cause)) return cause;
        seen.add(cause);
        let changed = false;
        const entries: [string, unknown][] = [];
        for (const [key, entry] of Object.entries(cause)) {
          const updated = redactValue(entry, seen);
          if (updated !== entry) changed = true;
          entries.push([key, updated]);
        }
        // SAFETY: `Object.fromEntries(entries)` preserves every key of the plain object with redacted values.
        return (changed ? Object.fromEntries(entries) : cause) as Value;
      }
    }
    return cause;
  };

  const redactDetails = <Details extends object>(
    details: HostErrorDetails<Details> | undefined,
    seen: WeakSet<object>,
  ): HostErrorDetails<Details> | undefined =>
    details === undefined ? undefined : redactValue(details, seen);

  const clone = (current: Error, seen: WeakSet<object>): Error => {
    if (seen.has(current)) {
      const message = redact(current.message);
      return message === current.message ? current : new Error(message);
    }
    seen.add(current);
    const message = redact(current.message);
    const stack = current.stack !== undefined ? redact(current.stack) : undefined;
    const rawCause =
      current instanceof InterruptedTurnResumeError
        ? (current.resumeCause ?? current.cause)
        : current.cause;
    const nextCause = rawCause !== undefined ? redactCause(rawCause, seen) : undefined;
    const aggregateErrors =
      current instanceof AggregateError
        ? current.errors.map((entry) => redactCause(entry, seen))
        : undefined;
    const errorsChanged =
      current instanceof AggregateError &&
      aggregateErrors !== undefined &&
      aggregateErrors.some((entry, index) => entry !== current.errors[index]);
    const currentDetails =
      current instanceof HostOperationError ||
      current instanceof HostValidationError ||
      current instanceof HostResourceError
        ? current.details
        : undefined;
    const nextDetails = redactDetails(currentDetails, seen);
    const detailsChanged = nextDetails !== currentDetails;

    if (
      !errorsChanged &&
      !detailsChanged &&
      nextCause === rawCause &&
      message === current.message &&
      stack === current.stack
    ) {
      return current;
    }

    let next: Error;
    if (current instanceof HostOperationError) {
      next =
        nextDetails !== undefined
          ? new HostOperationError({
              operation: current.operation,
              message,
              cause: nextCause,
              details: nextDetails,
            })
          : new HostOperationError({ operation: current.operation, message, cause: nextCause });
    } else if (current instanceof HostValidationError) {
      next =
        nextDetails !== undefined
          ? new HostValidationError({
              field: current.field,
              message,
              cause: nextCause,
              details: nextDetails,
            })
          : new HostValidationError({ field: current.field, message, cause: nextCause });
    } else if (current instanceof HostResourceError) {
      next =
        nextDetails !== undefined
          ? new HostResourceError({
              resource: current.resource,
              operation: current.operation,
              message,
              cause: nextCause,
              details: nextDetails,
            })
          : new HostResourceError({
              resource: current.resource,
              operation: current.operation,
              message,
              cause: nextCause,
            });
    } else if (current instanceof AgentRuntimeQueryError) {
      const queryError = new AgentRuntimeQueryError(current.code, message);
      if (nextCause !== undefined) queryError.cause = nextCause;
      next = queryError;
    } else if (current instanceof InterruptedTurnResumeError) {
      next = new InterruptedTurnResumeError(
        current.nativeOutcome !== undefined
          ? {
              reason: current.reason,
              message,
              cause: nextCause,
              nativeOutcome: current.nativeOutcome,
            }
          : { reason: current.reason, message, cause: nextCause },
      );
    } else if (aggregateErrors !== undefined) {
      next = new AggregateError(
        aggregateErrors,
        message,
        nextCause !== undefined ? { cause: nextCause } : undefined,
      );
      next.name = current.name;
    } else {
      next = new Error(message, nextCause !== undefined ? { cause: nextCause } : undefined);
      next.name = current.name;
    }
    if (stack !== undefined) next.stack = stack;
    return next;
  };
  return cause instanceof Error ? clone(cause, new WeakSet()) : new Error(redact(String(cause)));
};

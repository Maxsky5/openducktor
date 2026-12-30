import { Effect, Schedule } from "effect";
import { hasNestedNodeErrorCode } from "../../effect/host-errors";

const HELD_PATH_CODES = ["EBUSY", "EPERM", "ENOTEMPTY"];

/** True when a filesystem error indicates that another process holds a file or folder handle. */
export const isHeldPathError = <E>(error: E): boolean =>
  HELD_PATH_CODES.some((code) => hasNestedNodeErrorCode(error, code));

/**
 * Retries a removal for up to two seconds while the operating system reports that something holds
 * the path. On Windows, a process that stops can hold its files and its working directory for a
 * short time. The `maxRetries` option of `rm` does this in Node.js, but Bun ignores it.
 */
export const retryWhilePathIsHeld = <A, E>(removal: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.retry(removal, {
    schedule: Schedule.spaced("200 millis"),
    times: 10,
    while: isHeldPathError,
  });

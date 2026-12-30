import type { StartupAttempt, StartupAttemptStore } from "./startup-attempt-store";
import { startupIsPending } from "./startup-navigation";

/** True when the session got the first message, false when it did not, and null while it can. */
export const firstMessageOutcome = (attempt: StartupAttempt | null): boolean | null => {
  // Edit choices and a discard release the attempt before the session gets the message.
  if (attempt === null) return false;
  const instruction = attempt.instruction?.state;
  if (instruction === "accepted" || instruction === "queued" || attempt.status.phase === "ready")
    return true;
  if (attempt.recoveryBlocked || instruction === "unknown") return null;
  // A failure before the save offers Retry, which sends the same message again.
  return attempt.ownership.state === "saved" && !startupIsPending(attempt) ? false : null;
};

/**
 * Follows a session start, also through its retries, until the session got the first message or
 * can no longer get it from this start.
 */
export const waitForFirstMessage = (
  attempts: Pick<StartupAttemptStore, "getAttempt" | "subscribe">,
  startupAttemptId: string,
): Promise<boolean> =>
  new Promise((resolve) => {
    const settle = (): boolean => {
      const outcome = firstMessageOutcome(attempts.getAttempt(startupAttemptId));
      if (outcome !== null) resolve(outcome);
      return outcome !== null;
    };
    if (settle()) return;
    const stop = attempts.subscribe(() => {
      if (settle()) stop();
    });
  });

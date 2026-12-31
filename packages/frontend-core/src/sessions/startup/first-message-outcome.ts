import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { draftIsGoalCommand } from "../goals/goal-send-rules";
import type { StartupAttempt, StartupAttemptStore } from "./startup-attempt-store";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { findStartOfSession, startupIsPending } from "./startup-navigation";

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

/** Resolves with the first value of `read` that is not null. */
const whenAttemptsGive = <Value>(
  attempts: Pick<StartupAttemptStore, "subscribe">,
  read: () => Value | null,
): Promise<Value> =>
  new Promise((resolve) => {
    const settle = (): boolean => {
      const value = read();
      if (value !== null) resolve(value);
      return value !== null;
    };
    if (settle()) return;
    const stop = attempts.subscribe(() => {
      if (settle()) stop();
    });
  });

/**
 * Follows a session start, also through its retries, until the session got the first message or
 * can no longer get it from this start.
 */
export const waitForFirstMessage = (
  attempts: Pick<StartupAttemptStore, "getAttempt" | "subscribe">,
  startupAttemptId: string,
): Promise<boolean> =>
  whenAttemptsGive(attempts, () => firstMessageOutcome(attempts.getAttempt(startupAttemptId)));

/** Resolves when no start can bring its first message to the session any more. */
export const whenSessionStarted = async (
  attempts: Pick<StartupAttemptStore, "getSnapshot" | "subscribe">,
  workspaceId: string | null,
  session: AgentSessionIdentity,
): Promise<void> => {
  await whenAttemptsGive(attempts, () => {
    const attempt = findStartOfSession(attempts.getSnapshot(), workspaceId, session);
    return !startupIsPending(attempt) || firstMessageOutcome(attempt) !== null ? true : null;
  });
};

/**
 * The first message that the chat shows until the runtime reports it. The runtime reports no
 * message for an accepted `/goal`, and the goal row confirms it instead. The composer has the text
 * again when the session cannot get the message from this start.
 */
export function pendingFirstMessageOf(
  attempt: StartupAttempt | null,
): AgentChatComposerDraft | null {
  const composer = attempt?.submittedComposer ?? null;
  if (firstMessageOutcome(attempt) === false) return null;
  if (composer && attempt?.instruction?.state === "accepted" && draftIsGoalCommand(composer))
    return null;
  return composer;
}

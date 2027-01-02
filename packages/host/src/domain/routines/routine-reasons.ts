import type { RoutineRunReason } from "@openducktor/contracts";
import type { SavedRoutineRunReason } from "./routine";

// A reason never holds a time or another value of one run. Notifications compare the text to tell
// a repeated problem from a new one.

const LATE_START_PASSED = "the time limit for a late start passed";

export const hostUnavailable: RoutineRunReason = {
  code: "host_unavailable",
  message: `OpenDucktor did not run or the computer was asleep, and ${LATE_START_PASSED}. Keep OpenDucktor running and the computer awake at the due times.`,
};
export const runnerUnavailable = (runnerName: string): RoutineRunReason => ({
  code: "runner_unavailable",
  message: `The runner ${runnerName} was not available, and ${LATE_START_PASSED}. Start OpenDucktor on that computer, or select another runner.`,
});
export const harnessUnavailable = (harnessName: string): RoutineRunReason => ({
  code: "harness_unavailable",
  message: `${harnessName} did not finish its start, and ${LATE_START_PASSED}. Check it in Settings > Agent runtimes.`,
});
/** `message` is the failure, which tells what to do. */
export const checkFailed = (message: string): RoutineRunReason => ({
  code: "check_failed",
  message: `OpenDucktor could not check if the run can start, and ${LATE_START_PASSED}. ${message}`,
});
export const previousRunActive = (sessionId: string, title: string): SavedRoutineRunReason => ({
  code: "previous_run_active",
  message: `The session “${title}” of an earlier run still works or waits for you. Finish or archive that session.`,
  blockingSessionId: sessionId,
});
export const previousRunStarting = (sessionId: string | null): SavedRoutineRunReason => ({
  code: "previous_run_active",
  message: "An earlier run of this Routine was still starting.",
  ...(sessionId !== null && { blockingSessionId: sessionId }),
});
export const routinePaused: RoutineRunReason = {
  code: "routine_paused",
  message: "The Routine was paused while the run waited to start.",
};
export const runnerForgotten: RoutineRunReason = {
  code: "routine_paused",
  message:
    "The runner of this Routine was removed while the run waited to start. Select another runner, then resume the Routine.",
};
export const scheduleChanged: RoutineRunReason = {
  code: "schedule_changed",
  message: "The schedule changed while the run waited to start.",
};
export const workspaceClosed: RoutineRunReason = {
  code: "workspace_closed",
  message: "The workspace was closed while the run waited to start.",
};
export const hostStopped: RoutineRunReason = {
  code: "host_stopped",
  message:
    "OpenDucktor stopped while it started the session, so the agent possibly did not get the prompt. Check the session, or use Run now.",
};
export const launchFailed = (message: string): RoutineRunReason => ({
  code: "launch_failed",
  message: message.trim() || "The session could not start. Check the settings of the Routine.",
});
export const deliveryUnconfirmed: RoutineRunReason = {
  code: "delivery_unconfirmed",
  message:
    "The session started, but OpenDucktor could not confirm that the agent got the prompt. Open the session and check it.",
};

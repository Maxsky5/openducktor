import type {
  AgentNotificationKind,
  TaskNotificationKind,
  OwnFieldNotificationKind,
} from "@openducktor/contracts";

export const NOTIFICATION_KIND_LABELS = {
  "agent.permission_requested": "Permission request",
  "agent.question_asked": "Question",
  "agent.session_error": "Session error",
  "agent.session_started": "Session started",
  "agent.session_idle": "Session idle",
  "task.auto_close_blocked": "Task not closed",
  "session.snooze_ended": "Snooze ended",
  "session.auto_archived": "Session archived",
  "session.auto_archive_blocked": "Session not archived",
  "runner.resources_low": "Runner low on memory or disk",
  "routine.run_problem": "Routine missed or failed",
} satisfies Record<AgentNotificationKind | TaskNotificationKind | OwnFieldNotificationKind, string>;

export const NOTIFICATION_KIND_DESCRIPTIONS = {
  "agent.permission_requested": "The agent needs permission to continue.",
  "agent.question_asked": "The agent has a question for you.",
  "agent.session_error": "The session reports an error.",
  "agent.session_started": "A main session starts.",
  "agent.session_idle": "The session becomes idle or finishes.",
  "task.auto_close_blocked":
    "The pull request of a task merged, but the pull request sync could not close the task.",
  "session.snooze_ended": "A snoozed session wakes at its set time.",
  "session.auto_archived": "OpenDucktor archived a session because its pull request merged.",
  "session.auto_archive_blocked":
    "The pull request of a session merged, but the archive or the worktree removal failed.",
  "runner.resources_low": "A machine that runs your agents is low on memory or disk space.",
  "routine.run_problem": "A run of a Routine did not start at its due time, or its start failed.",
} satisfies Record<AgentNotificationKind | TaskNotificationKind | OwnFieldNotificationKind, string>;

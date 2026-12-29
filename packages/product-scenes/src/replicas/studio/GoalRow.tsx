// The goal row of agent-chat-goal-row.tsx and agent-chat-goal-row.css: the goal of the session on
// the top edge of the composer. The label Goal, the status in its tone, and the objective share one
// line, which ends in an ellipsis. The actions follow agent-session-goal-row.ts in
// packages/frontend-core: Pause goal while the goal is active, Resume goal while it is paused, and
// Clear goal always. goal-row.ts raises the row and changes its status.
import {
  ChevronDown,
  CircleCheck,
  CirclePause,
  type LucideIcon,
  Pause,
  Play,
  Target,
  X,
} from "lucide-react";
import type { ReactElement } from "react";
import "./GoalRow.css";

/** The goal states of agentSessionGoalStatusSchema that the scenes show. */
export type GoalStatus = "active" | "paused" | "complete";

/** The status labels of agent-session-goal-row.ts. */
export const GOAL_STATUS_LABELS = {
  active: "Active",
  paused: "Paused",
  complete: "Complete",
} as const satisfies Record<GoalStatus, string>;

/** The tone of each status: blue work, a green goal that is met, and amber when it waits. */
export const GOAL_STATUS_TONES = {
  active: "info",
  paused: "warning",
  complete: "success",
} as const satisfies Record<GoalStatus, string>;

/** The icon of each status in agent-chat-goal-row.tsx, by its name in `data-icon`. */
export const GOAL_STATUS_ICONS = {
  active: "target",
  paused: "pause",
  complete: "check",
} as const satisfies Record<GoalStatus, string>;

type IconName = (typeof GOAL_STATUS_ICONS)[GoalStatus];

const ICONS = {
  target: Target,
  pause: CirclePause,
  check: CircleCheck,
} as const satisfies Record<IconName, LucideIcon>;

const ACTION_ICONS = { pause: Pause, resume: Play, clear: X } as const;

type GoalRowProps = { objective: string; status: GoalStatus };

export function GoalRow({ objective, status }: GoalRowProps): ReactElement {
  return (
    <div
      className="gr"
      data-goal-row=""
      data-status={status}
      data-tone={GOAL_STATUS_TONES[status]}
      data-icon={GOAL_STATUS_ICONS[status]}
    >
      <div className="gr-card">
        <span className="gr-toggle">
          <span className="gr-line">
            {Object.entries(ICONS).map(([name, Icon]) => (
              <Icon className="gr-icon" data-icon={name} key={name} />
            ))}
            <b className="gr-label">Goal</b>{" "}
            <span className="gr-status" data-goal-status="">
              {GOAL_STATUS_LABELS[status]}
            </span>{" "}
            <span className="gr-objective">{objective}</span>
          </span>
          <ChevronDown className="gr-chevron" />
        </span>
        <span className="gr-actions">
          {Object.entries(ACTION_ICONS).map(([action, Icon]) => (
            <span className="gr-action" data-goal-action={action} key={action}>
              <Icon />
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

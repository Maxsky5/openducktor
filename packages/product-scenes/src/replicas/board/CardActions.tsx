// The workflow action group of a task card in kanban-task-card.tsx: the button of the next step of
// the task, or its running session, and the menu of the other actions. The icons come from
// TASK_ACTION_ICON in task-action-ui.tsx. Close Task is the core action that leads on a merged task
// branch, with the warning look of coreTaskActionPrimaryVariant.
import {
  ChevronDown,
  CircleCheckBig,
  CirclePlay,
  type LucideIcon,
  SquareArrowOutUpRight,
  Undo2,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { flag } from "../flag";
import { Button } from "../ui/Button";
import { RoleIcon } from "../ui/RoleIcon";
import { type CardAction, PRIMARY_ACTIONS, type RoleId } from "../vocabulary";
import type { CardActionsData } from "./model";
import "./CardActions.css";

/** An action that starts a session shows the icon of its role. The others show a lucide icon. */
type CardIcon = { role: RoleId } | { Icon: LucideIcon };

const ICONS = {
  "Start Spec": { role: "spec" },
  "Open Spec": { Icon: SquareArrowOutUpRight },
  "Start Planner": { role: "planner" },
  "Start Builder": { role: "build" },
  "Address QA Feedbacks": { role: "build" },
  "Request QA Review": { role: "qa" },
  "Approve Task": { Icon: CircleCheckBig },
  "Request Changes": { Icon: Undo2 },
  "Open Builder": { Icon: SquareArrowOutUpRight },
  "Close Task": { Icon: CircleCheckBig },
} as const satisfies Record<CardAction, CardIcon>;

/** The look of the button of an action: filled for the next step, warning for Close Task. */
function variantOf(action: CardAction): "default" | "outline" | "warning" {
  if (action === "Close Task") return "warning";
  return PRIMARY_ACTIONS.has(action) ? "default" : "outline";
}

function ActionIcon({ action }: { action: CardAction }): ReactElement {
  const icon = ICONS[action];
  return "role" in icon ? <RoleIcon role={icon.role} /> : <icon.Icon />;
}

function MainAction({ action, session }: CardActionsData): ReactNode {
  if (session) {
    return (
      <Button variant="outline" size="sm" className="card-action card-session" data-card-action>
        <CirclePlay />
        {session.role}
        <em>{session.status}</em>
      </Button>
    );
  }
  if (!action) return null;
  return (
    <Button variant={variantOf(action)} size="sm" className="card-action" data-card-action>
      <ActionIcon action={action} />
      {action}
    </Button>
  );
}

export function CardActions(data: CardActionsData): ReactElement {
  // A board action, a secondary action, or a session chip and its menu read as one split button,
  // as task-workflow-action-group.tsx. A warning action keeps its menu apart.
  const variant = !data.session && data.action !== undefined ? variantOf(data.action) : undefined;
  const joined = data.session
    ? "session"
    : variant === "default" || variant === "outline"
      ? variant
      : undefined;
  return (
    <div
      className="card-actions"
      data-card-actions=""
      data-joined={joined}
      data-waiting={flag(data.session?.status === "Waiting input")}
    >
      <MainAction {...data} />
      <Button variant="outline" size="sm" className="card-menu" data-card-menu>
        <ChevronDown />
      </Button>
    </div>
  );
}

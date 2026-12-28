// The workflow action group of a task card in kanban-task-card.tsx: the button of the next step of
// the task, or its running session, and the menu of the other actions when the task has some. The
// icons come from TASK_ACTION_ICON in task-action-ui.tsx. Close Task is the core action that leads
// on a merged task branch, with the warning look of coreTaskActionPrimaryVariant.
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
import { type CardAction, PRIMARY_ACTIONS, type Role, type RoleId } from "../vocabulary";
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

/** The actions of a planned feature that have no other action next to them. */
const LONE_ACTIONS: ReadonlySet<CardAction> = new Set(["Start Spec", "Start Planner"]);
/** The roles whose running session leaves a planned feature no other action. */
const LONE_ROLES: ReadonlySet<Role> = new Set(["Spec", "Planner"]);

/** The menu shows when the task has another action, as task-workflow-action-group.tsx does. */
function showsMenu({ action, session, menu }: CardActionsData): boolean {
  if (menu !== undefined) return menu;
  if (session) return !LONE_ROLES.has(session.role);
  return action !== undefined && !LONE_ACTIONS.has(action);
}

function MainAction({ action, session }: CardActionsData): ReactNode {
  if (session) {
    return (
      <Button
        variant="outline"
        size="sm"
        className="card-action card-session"
        data-card-action
        data-card-session={session.role}
      >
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

/**
 * What the menu joins: a board action, a secondary action, or a session chip reads with its menu as
 * one split button. A warning action keeps its menu apart.
 */
function joinOf({
  action,
  session,
}: CardActionsData): "session" | "default" | "outline" | undefined {
  if (session) return "session";
  const variant = action && variantOf(action);
  return variant === "warning" ? undefined : variant;
}

export function CardActions(data: CardActionsData): ReactElement {
  const menu = showsMenu(data);
  return (
    <div
      className="card-actions"
      data-card-actions=""
      data-joined={menu ? joinOf(data) : undefined}
      data-waiting={flag(data.session?.status === "Waiting input")}
    >
      <MainAction {...data} />
      {menu && (
        <Button variant="outline" size="sm" className="card-menu" data-card-menu>
          <ChevronDown />
        </Button>
      )}
    </div>
  );
}

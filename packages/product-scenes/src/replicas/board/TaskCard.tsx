// A task card of kanban-task-card.tsx: the title, the kind and the priority with the task ID, the
// Merged badge, the QA verdict, and the pull request, the links to the saved sessions, and the
// workflow actions. The whole card opens the task details. A card with an active session shows the
// running beam, and a session that waits for input glows. A card with a name holds a hidden link for
// each other role, which cards.ts shows when the session of the role ends.
import { Copy, GitMerge, SquareArrowOutUpRight } from "lucide-react";
import type { ReactElement } from "react";
import { TASKS } from "../../sample/tasks";
import { taskId } from "../../sample/workspace";
import { type Activity, ROLE_LABELS, ROLES } from "../vocabulary";
import { Badge } from "./Badge";
import { CardActions } from "./CardActions";
import type { CardData } from "./model";
import { PrBadge } from "./PrBadge";
import { TaskBadges } from "./TaskBadges";
import "./TaskCard.css";

/** The roles whose session a card can link to, in the order of the workflow. */
const SESSION_ROLES = ROLES.map((role) => ROLE_LABELS[role]);

function activityOf(session: CardData["session"]): Activity {
  if (!session) return "idle";
  return session.status === "Waiting input" ? "waiting" : "working";
}

export function TaskCard({
  task,
  name,
  action,
  session,
  menu,
  pr,
  rejected = false,
  merged = false,
  links = [],
}: CardData): ReactElement {
  const { title, kind, priority } = TASKS[task];
  return (
    <div className="card" data-activity={activityOf(session)} data-card={name ?? ""}>
      <span className="card-beam" aria-hidden="true" />
      <div className="card-content">
        <p className="card-title">{title}</p>
        <div className="card-meta">
          <TaskBadges kind={kind} priority={priority} />
          <span className="card-id">
            <code data-task-id="">{taskId(task)}</code>
            <Copy className="i12" />
          </span>
        </div>
        <div className="card-status" data-badges="">
          {merged && (
            <Badge tone="merged" data-merged-badge>
              <GitMerge />
              Merged
            </Badge>
          )}
          {rejected && (
            <Badge tone="rejected" data-qa-badge>
              QA Rejected
            </Badge>
          )}
          {pr && <PrBadge number={pr} />}
        </div>
        <div className="card-footer" data-card-footer="">
          <div className="card-links">
            {(name === undefined ? links : SESSION_ROLES).map((role) => (
              <span
                className="card-link"
                data-card-link={role}
                hidden={!links.includes(role)}
                key={role}
              >
                {role}
                <SquareArrowOutUpRight className="i12" />
              </span>
            ))}
          </div>
          <CardActions action={action} session={session} menu={menu} />
        </div>
      </div>
    </div>
  );
}

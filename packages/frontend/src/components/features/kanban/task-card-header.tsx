import {
  hasTaskCardIssues,
  type TaskCardStatusProps,
  useTaskCardIssues,
} from "@openducktor/frontend-core/tasks/board/use-task-card-status";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { Check, CircleDot, Copy, type LucideIcon, TriangleAlert } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { sourceIssueLabel } from "@openducktor/frontend-core/git/git-provider-label";
import {
  PULL_REQUEST_STATE_LABELS,
  pullRequestLabel,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import {
  PULL_REQUEST_STATE_ICON_CLASS_NAMES,
  PULL_REQUEST_STATE_ICONS,
} from "@/components/features/pull-request-state-icon";
import { useOpenPullRequest } from "@/components/features/use-open-pull-request";
import { useOpenSourceIssue } from "@/components/features/use-open-source-issue";
import { Button } from "@/components/ui/button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { getPriorityStyle, taskIssueTypeStyle } from "./kanban-task-badge-model";
import { PriorityBars } from "./priority-bars";

type IconProps = { task: TaskCard; onOpenDetails: (taskId: string) => void };
type HeaderProps = TaskCardStatusProps & IconProps;

/** The top line of a card: the type and the ID on the left, its links and the priority on the right. */
export function TaskCardHeader(props: HeaderProps): ReactElement {
  const { task, onOpenDetails } = props;
  return (
    <div className="mb-1.5 flex h-5 min-w-0 items-center gap-1.5">
      <TaskTypeIcon task={task} onOpenDetails={onOpenDetails} />
      <span className="trim-text min-w-0 truncate font-mono text-[11px] text-muted-foreground">
        {shortTaskId(task.id)}
      </span>
      <CopyTaskId taskId={task.id} className="-ml-0.5 size-4" />
      <div className="ml-auto flex shrink-0 items-center gap-2.5">
        {hasTaskCardIssues(props) ? <TaskIssuesIcon {...props} /> : null}
        <TaskReferences task={task} />
        <TaskPriority task={task} onOpenDetails={onOpenDetails} />
      </div>
    </div>
  );
}

export function CompactTaskHeader(props: HeaderProps): ReactElement {
  const { task, onOpenDetails } = props;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <TaskTypeIcon task={task} onOpenDetails={onOpenDetails} />
        <TaskPriority task={task} onOpenDetails={onOpenDetails} />
        <button
          type="button"
          data-kanban-control="details"
          aria-label={`Open details for ${task.title}`}
          className="min-w-0 flex-1 rounded-sm text-left text-sm font-medium text-foreground outline-none after:absolute after:-inset-px after:z-1 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
          title={task.title}
          onClick={() => onOpenDetails(task.id)}
        >
          <span className="block truncate">{task.title}</span>
        </button>
      </div>
      {hasTaskCardIssues(props) ? <TaskIssuesIcon {...props} /> : null}
      <CopyTaskId taskId={task.id} className="size-6" />
    </div>
  );
}

/** The part after the workspace prefix, which the tasks of one workspace share. */
const shortTaskId = (taskId: string): string => taskId.slice(taskId.lastIndexOf("-") + 1);

function CopyTaskId({ taskId, className }: { taskId: string; className: string }): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    getSuccessDescription: (value) => value,
    errorLogContext: "CopyTaskId",
  });
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("text-muted-foreground hover:bg-muted hover:text-foreground", className)}
      aria-label="Copy task ID"
      title="Copy task ID"
      onClick={() => void copyToClipboard(taskId)}
    >
      {copied ? <Check className="size-3 text-success-icon" /> : <Copy className="size-3" />}
    </Button>
  );
}

/** The links to the pull request and to the source issue of a task. */
export function TaskReferences({
  task: { pullRequest, sourceIssue },
}: {
  task: TaskCard;
}): ReactElement {
  const openPullRequest = useOpenPullRequest();
  const openSourceIssue = useOpenSourceIssue();
  return (
    <>
      {pullRequest ? (
        <TaskReference
          icon={PULL_REQUEST_STATE_ICONS[pullRequest.state]}
          iconClassName={PULL_REQUEST_STATE_ICON_CLASS_NAMES[pullRequest.state]}
          label={pullRequestLabel(pullRequest)}
          detail={PULL_REQUEST_STATE_LABELS[pullRequest.state]}
          number={pullRequest.number}
          onOpen={() => openPullRequest(pullRequest)}
        />
      ) : null}
      {sourceIssue ? (
        <TaskReference
          icon={CircleDot}
          label={sourceIssueLabel(sourceIssue)}
          number={sourceIssue.number}
          onOpen={() => openSourceIssue(sourceIssue)}
        />
      ) : null}
    </>
  );
}

function TaskReference({
  icon: Icon,
  iconClassName,
  label,
  detail,
  number,
  onOpen,
}: {
  icon: LucideIcon;
  iconClassName?: string;
  label: string;
  detail?: string;
  number: number | string;
  onOpen: () => void;
}): ReactElement {
  return (
    <CardButton
      aria-label={label}
      title={detail ? `${label}: ${detail}` : label}
      onClick={onOpen}
      className="gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
    >
      <Icon className={cn("size-3.5", iconClassName)} aria-hidden="true" />
      <span className="trim-text">#{number}</span>
    </CardButton>
  );
}

/** One warning for every problem of the task, with the details in its tooltip. */
function TaskIssuesIcon(props: TaskCardStatusProps): ReactElement | null {
  const issues = useTaskCardIssues(props);
  if (!issues.size) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild openOnClick>
        <CardButton
          data-kanban-control="issues"
          aria-label={`Task issues: ${Array.from(issues.values()).join(", ")}`}
          className="text-warning-muted"
        >
          <TriangleAlert className="size-3.5" aria-hidden="true" />
        </CardButton>
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="grid max-h-72 max-w-64 gap-2 overflow-y-auto py-1 text-pretty wrap-anywhere">
          {Array.from(issues, ([detail, heading]) => (
            <div key={detail} className="grid gap-0.5">
              <p className="font-medium">{heading}</p>
              <p>{detail}</p>
            </div>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function TaskTypeIcon({ task, onOpenDetails }: IconProps): ReactElement {
  const { icon: Icon, iconClassName, label } = taskIssueTypeStyle(task);
  return (
    <CardButton
      data-kanban-control="type"
      aria-label={`Issue type: ${label}`}
      title={label}
      className={iconClassName}
      onClick={() => onOpenDetails(task.id)}
    >
      <Icon className="size-3.5" aria-hidden="true" />
    </CardButton>
  );
}

function TaskPriority({ task, onOpenDetails }: IconProps): ReactElement {
  const { label, hint } = getPriorityStyle(task.priority);
  return (
    <CardButton
      data-kanban-control="priority"
      aria-label={`Priority: ${hint}`}
      title={`${label}: ${hint}`}
      onClick={() => onOpenDetails(task.id)}
    >
      <PriorityBars priority={task.priority} />
    </CardButton>
  );
}

/**
 * A small button in a line of a card. Use `title` for a short hint. A board shows hundreds of these
 * buttons, and a `Tooltip` on each one takes a third of the time to mount the board.
 */
export function CardButton({ className, ...props }: ComponentProps<"button">): ReactElement {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

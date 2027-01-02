import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { Server, Tag } from "lucide-react";
import { type ReactElement, useId, useMemo } from "react";
import { TaskLabelChip } from "@/components/ui/task-label-chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { KANBAN_CARD_CONTENT_WIDTH_PX, KANBAN_LABEL_ROW_GAP_PX } from "./kanban-layout";
import { measureTextWidth, resolveTaskLabelOverflow } from "./kanban-task-label-overflow";
import { CardButton, TaskReferences } from "./task-card-header";

const RUNNER_TEXT_CLASS = "text-xs";
/** The `size-3.5` icon and the `gap-1.5` of the runner. */
const RUNNER_ICON_AND_GAP_PX = 20;
/** The `max-w-30` of a runner beside labels. Its `title` gives the full name. */
const RUNNER_MAX_WIDTH_PX = 120;

const runnerWidthBesideLabels = (name: string): number =>
  Math.min(RUNNER_ICON_AND_GAP_PX + measureTextWidth(name, RUNNER_TEXT_CLASS), RUNNER_MAX_WIDTH_PX);

type RunnerProps = {
  task: TaskCard;
  runnerName: string | undefined;
  onOpenDetails: (taskId: string) => void;
};

/** The second line of a compact card: its runner and its links. A compact card shows no labels. */
export function CompactTaskContext({
  task,
  runnerName,
  onOpenDetails,
}: RunnerProps): ReactElement | null {
  const hasReferences = Boolean(task.pullRequest || task.sourceIssue);
  if (!runnerName && !hasReferences) return null;
  return (
    <div className="flex h-5 min-w-0 items-center gap-2">
      {runnerName ? (
        <TaskRunner name={runnerName} onOpenDetails={() => onOpenDetails(task.id)} />
      ) : null}
      {hasReferences ? (
        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          <TaskReferences task={task} />
        </div>
      ) : null}
    </div>
  );
}

function TaskRunner({
  name,
  isBesideLabels = false,
  onOpenDetails,
}: {
  name: string;
  isBesideLabels?: boolean;
  onOpenDetails: () => void;
}): ReactElement {
  return (
    <CardButton
      data-kanban-control="runner"
      aria-label={`Runner: ${name}`}
      title={name}
      className={cn(
        "min-w-0 shrink gap-1.5 text-muted-foreground",
        RUNNER_TEXT_CLASS,
        isBesideLabels && "max-w-30",
      )}
      onClick={onOpenDetails}
    >
      <Server className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="trim-text truncate">{name}</span>
    </CardButton>
  );
}

/** The runner of a task, and then its labels. */
export function TaskRunnerAndLabels({
  task,
  runnerName,
  onOpenDetails,
}: RunnerProps): ReactElement | null {
  const { labels } = task;
  const hasLabels = labels.length > 0;
  const reservedWidth =
    runnerName && hasLabels ? runnerWidthBesideLabels(runnerName) + KANBAN_LABEL_ROW_GAP_PX : 0;
  const { visibleLabels, hiddenLabels } = useMemo(
    () =>
      resolveTaskLabelOverflow(labels, {
        availableWidthPx: KANBAN_CARD_CONTENT_WIDTH_PX - reservedWidth,
      }),
    [labels, reservedWidth],
  );
  if (!runnerName && !hasLabels) return null;

  return (
    <div
      className="relative flex min-h-5 min-w-0 items-center gap-1.5"
      data-testid="kanban-task-label-row"
    >
      {runnerName ? (
        <TaskRunner
          name={runnerName}
          isBesideLabels={hasLabels}
          onOpenDetails={() => onOpenDetails(task.id)}
        />
      ) : null}
      {visibleLabels.map((label) => (
        <TaskLabelChip key={label} label={label} className="shrink-0" />
      ))}
      {hiddenLabels.length > 0 ? <TaskLabelOverflowIndicator hiddenLabels={hiddenLabels} /> : null}
    </div>
  );
}

function TaskLabelOverflowIndicator({ hiddenLabels }: { hiddenLabels: string[] }): ReactElement {
  const hiddenLabelsDescriptionId = useId();

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild openOnClick>
          <button
            type="button"
            className="inline-flex h-6 shrink-0 items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Show ${hiddenLabels.length} more labels`}
            aria-describedby={hiddenLabelsDescriptionId}
            data-testid="kanban-task-label-overflow"
          >
            +{hiddenLabels.length}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64 px-2.5 py-2">
          <div className="flex flex-col gap-1">
            {hiddenLabels.map((label) => (
              <div key={label} className="flex items-center gap-1.5">
                <Tag className="size-3 shrink-0" />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </TooltipContent>
      </Tooltip>
      <span
        id={hiddenLabelsDescriptionId}
        className="sr-only"
        data-testid="kanban-task-label-tooltip"
      >
        {hiddenLabels.join(", ")}
      </span>
    </>
  );
}

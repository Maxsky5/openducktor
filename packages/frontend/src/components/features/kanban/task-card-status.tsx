import {
  useTaskCardStatus,
  type TaskCardStatusProps,
} from "@openducktor/frontend-core/tasks/board/use-task-card-status";
import { TriangleAlert } from "lucide-react";
import { RunnerIcon, RunnerLabel, RunnerName } from "@/components/features/runners/runner-owner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";

export function TaskCardStatus(props: TaskCardStatusProps) {
  const { identity, issues, label } = useTaskCardStatus(props);
  if (!issues.size) {
    return identity ? <RunnerName identity={identity} className="mt-1.5 self-start" /> : null;
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={label}
          className="mt-1 -ml-1 h-6 max-w-full self-start gap-1.5 rounded-md px-1 text-xs text-warning-muted hover:bg-warning-tint hover:text-warning-muted"
        >
          {identity?.problem ? (
            <RunnerIcon status={identity.status} />
          ) : (
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="truncate">
            {identity ? <RunnerLabel identity={identity} /> : "Task issues"}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Task issues"
        className="grid max-h-72 gap-3 overflow-y-auto p-3"
      >
        {Array.from(issues, ([detail, heading]) => (
          <div key={detail} className="grid min-w-0 gap-1 break-words">
            <h3 className="text-sm font-medium">{heading}</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

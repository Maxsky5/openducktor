import type { WorkflowSourceChoice } from "@openducktor/frontend-core/tasks/create/new-task-workflow-choice";
import { type ReactElement, useId } from "react";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";

const NONE = "none";

/** The runner whose repository workflows join the list of the workflow step. */
export function WorkflowSourceTabs({ source }: { source: WorkflowSourceChoice }): ReactElement {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span id={labelId} className="text-sm font-medium text-foreground">
          Repository workflows
        </span>
        <ToggleTabs
          aria-labelledby={labelId}
          value={source.runnerId ?? NONE}
          onValueChange={(value) => source.select(value === NONE ? null : value)}
          className="h-auto min-h-9 max-w-full flex-wrap gap-1"
        >
          <ToggleTabsItem value={NONE} className="h-7">
            None
          </ToggleTabsItem>
          {source.options.map(({ runner, problem, disabled }) => (
            <ToggleTabsItem
              key={runner.runnerId}
              value={runner.runnerId}
              disabled={disabled}
              className="h-7 max-w-full min-w-44"
            >
              <RunnerIcon status={runner.status} />
              <span className="truncate">
                {runner.displayName}
                {problem ? (
                  <span className={runner.status === "offline" ? "sr-only" : undefined}>
                    {` · ${problem}`}
                  </span>
                ) : null}
              </span>
            </ToggleTabsItem>
          ))}
        </ToggleTabs>
      </div>
      {source.issues ? (
        <p role="status" className="text-xs text-warning-muted">
          {source.issues}
        </p>
      ) : null}
    </div>
  );
}

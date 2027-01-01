import type { RunnerSummary } from "@openducktor/contracts";
import { useRunnerResources } from "@openducktor/frontend-core/queries/runner-resources";
import {
  fullResourceMeasures,
  type MeasuredResourcesState,
  RUNNER_UPDATE_FOR_RESOURCES,
  shortResourceMeasures,
} from "@openducktor/frontend-core/runners/resource-measures";
import { ChevronDown } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import {
  ResourceRows,
  ResourceSummary,
} from "@/components/features/runners/resource-measure-views";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { cn } from "@/lib/utils";

/**
 * The header of one machine above its commands: its name and its resources. It reads them at once
 * when the view opens. A machine without resources shows its name only when `showName` is set.
 */
export function MachineRow({
  runner,
  showName,
}: {
  runner: RunnerSummary;
  showName: boolean;
}): ReactElement | null {
  const state = useRunnerResources(runner.runnerId);
  if (state.kind === "none") return showName ? <MachineLine runner={runner} /> : null;
  if (state.kind === "runner_update_required")
    return (
      <MachineLine runner={runner}>
        <span className="truncate text-xs text-muted-foreground">
          {RUNNER_UPDATE_FOR_RESOURCES}
        </span>
      </MachineLine>
    );
  return <MachineResourcesRow runner={runner} state={state} />;
}

function MachineLine({
  runner,
  className,
  children,
}: {
  runner: RunnerSummary;
  className?: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <div
      className={cn(
        "relative flex h-9 items-center justify-between gap-4 border-b border-border/60 px-3.5",
        className,
      )}
    >
      <RunnerStatus
        runner={runner}
        compact
        className="gap-2.5 text-[13px] font-semibold text-foreground"
      />
      {children}
    </div>
  );
}

/** The whole line opens one line for each resource, with every disk. */
function MachineResourcesRow({
  runner,
  state,
}: {
  runner: RunnerSummary;
  state: MeasuredResourcesState;
}): ReactElement {
  const { displayName } = runner;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div>
      <MachineLine
        runner={runner}
        className={cn("transition-colors hover:bg-accent/40", open && "border-transparent")}
      >
        <span className="flex shrink-0 items-center gap-2.5">
          {open ? null : (
            <ResourceSummary measures={shortResourceMeasures(state)} runnerName={displayName} />
          )}
          <button
            type="button"
            className="flex size-4 items-center justify-center text-faint-70 outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            aria-label={`Resource details of ${displayName}`}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform duration-200 ease-(--motion-ease-out)",
                open && "rotate-180",
              )}
              aria-hidden="true"
            />
          </button>
        </span>
      </MachineLine>
      <div id={detailsId}>
        <CssPresenceReveal open={open} className="border-b border-border/60 px-3.5 pb-2">
          <ResourceRows measures={fullResourceMeasures(state)} runnerName={displayName} />
        </CssPresenceReveal>
      </div>
    </div>
  );
}

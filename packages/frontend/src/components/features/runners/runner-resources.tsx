import type { RunnerSummary } from "@openducktor/contracts";
import { useRunnerResources } from "@openducktor/frontend-core/queries/runner-resources";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  fullResourceMeasures,
  type MeasuredResourcesState,
  missingMemoryAlertReason,
  RUNNER_UPDATE_FOR_RESOURCES,
  shortResourceMeasures,
} from "@openducktor/frontend-core/runners/resource-measures";
import { ChevronDown } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { cn } from "@/lib/utils";
import { ResourceRows, ResourceSummary } from "./resource-measure-views";

/**
 * The resources of the machine that runs a session, also when it is the only runner. An offline
 * runner shows its status instead.
 */
export function SessionRunnerResources({ runnerId }: { runnerId: string }): ReactElement | null {
  const state = useRunnerResources(runnerId);
  const runner = useRunners().data?.runners.find((row) => row.runnerId === runnerId);
  if (!runner || state.kind === "none") return null;
  const { displayName } = runner;
  return (
    <div className="p-1.5">
      {state.kind === "runner_update_required" ? (
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{RUNNER_UPDATE_FOR_RESOURCES}</p>
      ) : (
        <ResourceRows
          measures={shortResourceMeasures(state)}
          runnerName={displayName}
          rowClassName="px-2.5"
        />
      )}
    </div>
  );
}

/** The resources on the page of a runner, with every watched disk. */
export function RunnerResourcesSection({
  runner,
}: {
  runner: Pick<RunnerSummary, "runnerId" | "displayName">;
}): ReactElement | null {
  const state = useRunnerResources(runner.runnerId);
  if (state.kind === "none") return null;
  if (state.kind === "runner_update_required")
    return (
      <section className="grid gap-3" aria-label="Resources">
        <h3 className="text-sm font-semibold">Resources</h3>
        <p className="text-sm text-muted-foreground">{RUNNER_UPDATE_FOR_RESOURCES}</p>
      </section>
    );
  return <RunnerResourcesPanel runnerName={runner.displayName} state={state} />;
}

/** The header shows the short values. Select it to open one row for each resource. */
function RunnerResourcesPanel({
  runnerName,
  state,
}: {
  runnerName: string;
  state: MeasuredResourcesState;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const rowsId = useId();
  const noMemoryAlert = missingMemoryAlertReason(state);
  return (
    <section aria-label="Resources">
      <div className="group/resources relative flex min-h-5 items-center justify-between gap-4">
        <h3>
          <button
            type="button"
            className="block text-sm font-semibold outline-none after:absolute after:-inset-x-2 after:-inset-y-1 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            aria-expanded={open}
            aria-controls={rowsId}
            onClick={() => setOpen(!open)}
          >
            Resources
          </button>
        </h3>
        <div className="flex items-center gap-2.5">
          {open && noMemoryAlert !== null ? (
            // Above the button, so the pointer reaches the reason.
            <span className="relative z-10 text-xs text-muted-foreground" title={noMemoryAlert}>
              No memory alert
            </span>
          ) : null}
          {open ? null : (
            <ResourceSummary measures={shortResourceMeasures(state)} runnerName={runnerName} />
          )}
          <ChevronDown
            className={cn(
              "size-4 text-muted-foreground transition-[color,rotate] duration-200 ease-(--motion-ease-out) group-hover/resources:text-foreground",
              open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </div>
      </div>
      <div id={rowsId}>
        <CssPresenceReveal open={open} className="pt-3">
          <ResourceRows
            measures={fullResourceMeasures(state)}
            runnerName={runnerName}
            className="divide-y divide-border rounded-xl border border-border bg-card text-sm"
            rowClassName="h-10 px-4"
          />
        </CssPresenceReveal>
      </div>
    </section>
  );
}

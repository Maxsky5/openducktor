import type { RunnerSummary } from "@openducktor/contracts";
import { useRunnerResources } from "@openducktor/frontend-core/queries/runner-resources";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  fullResourceMeasures,
  resourceNotes,
  RUNNER_UPDATE_FOR_RESOURCES,
  shortResourceMeasures,
} from "@openducktor/frontend-core/runners/resource-measures";
import type { ReactElement } from "react";
import { ResourceRows } from "./resource-measure-views";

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

/** The resources on the page of a runner: every watched disk, and what limits the values. */
export function RunnerResourcesSection({
  runner,
}: {
  runner: Pick<RunnerSummary, "runnerId" | "displayName">;
}): ReactElement | null {
  const state = useRunnerResources(runner.runnerId);
  const { displayName } = runner;
  if (state.kind === "none") return null;
  return (
    <section className="grid gap-3" aria-label="Resources">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-sm font-semibold">Resources</h3>
        {state.kind === "runner_update_required" ? null : (
          <p className="text-xs text-muted-foreground">
            {resourceNotes(state).map(({ text, reason }, index) => (
              <span key={text} title={reason}>
                {index > 0 ? " · " : null}
                {text}
              </span>
            ))}
          </p>
        )}
      </div>
      {state.kind === "runner_update_required" ? (
        <p className="text-sm text-muted-foreground">{RUNNER_UPDATE_FOR_RESOURCES}</p>
      ) : (
        <ResourceRows
          measures={fullResourceMeasures(state)}
          runnerName={displayName}
          className="divide-y divide-border rounded-xl border border-border bg-card text-sm"
          rowClassName="h-10 px-4"
        />
      )}
    </section>
  );
}

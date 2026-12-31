import type { RunnerSummary } from "@openducktor/contracts";
import { runnerDetails } from "@openducktor/frontend-core/connection/runner-selection";
import type { ComponentProps } from "react";
import { RunnerIcon } from "./runner-owner";
import { RunnerAvailability } from "./runner-picker";

/** The icon, the name, and the computer details of one runner. */
export function RunnerIdentity({
  runner,
  attention,
}: {
  runner: RunnerSummary;
  attention?: ComponentProps<typeof RunnerIcon>["attention"];
}) {
  const { displayName } = runner;
  return (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-muted/50 text-muted-foreground">
        <RunnerIcon status={runner.status} attention={attention} className="size-5" />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5 text-left">
        <span className="flex min-w-0 items-center gap-x-3">
          <span className="truncate text-sm font-medium" title={displayName}>
            {displayName}
          </span>
          <RunnerAvailability runner={runner} />
        </span>
        <span className="whitespace-normal text-xs text-muted-foreground">
          {runnerDetails(runner)}
        </span>
      </span>
    </>
  );
}

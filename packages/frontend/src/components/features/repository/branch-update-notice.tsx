import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import type { BranchUpdateProblem } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { formatDateTime } from "@openducktor/frontend-core/lib/date-time";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import { runBranchUpdate } from "@openducktor/frontend-core/queries/branch-auto-update";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, RotateCw, TriangleAlert } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** The icon of a problem of an automatic branch update. */
export function BranchUpdateProblemIcon({
  outcome,
  className,
}: Pick<BranchUpdateProblem, "outcome"> & { className?: string }): ReactElement {
  const failed = outcome === "failed";
  const Icon = failed ? CircleAlert : TriangleAlert;
  return (
    <Icon
      className={cn(
        "size-4 shrink-0",
        failed ? "text-destructive" : "text-warning-muted",
        className,
      )}
      aria-hidden="true"
    />
  );
}

/** Why an automatic update did not move the branch, and what the user can do about it. */
export function BranchUpdateNotice({
  checkout,
  problem,
}: {
  checkout: RunnerWorkspaceRef;
  problem: BranchUpdateProblem;
}): ReactElement {
  const { outcome, message, checkedAt } = problem;
  const branch = problem.branch ?? "The default target branch";
  const details = problem.outcome === "failed" ? problem.details : undefined;
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <BranchUpdateProblemIcon outcome={outcome} className="my-0.5" />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4">
          <p className="min-w-0 text-sm font-medium leading-5 text-foreground [overflow-wrap:anywhere]">
            {outcome === "failed"
              ? `${branch} could not be updated`
              : `${branch} was not updated automatically`}
          </p>
          <p className="text-xs text-muted-foreground">
            Last checked <time dateTime={checkedAt}>{formatDateTime(checkedAt)}</time>
          </p>
        </div>
        <p className="text-xs text-foreground [overflow-wrap:anywhere]">
          {/* The host puts a command between backticks, so every second part is a command. */}
          {message.split("`").map((part, index) =>
            index % 2 === 1 ? (
              <code
                key={part}
                className="whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-[11px]"
              >
                {part}
              </code>
            ) : (
              part
            ),
          )}
        </p>
        {details ? <ErrorDetails text={details} /> : null}
        <TryAgain checkout={checkout} />
      </div>
    </div>
  );
}

/** The check time has no seconds, so a new check with the same problem must say that it ran. */
function TryAgain({ checkout }: { checkout: RunnerWorkspaceRef }): ReactElement {
  const queryClient = useQueryClient();
  const { mutate, isPending, isSuccess, error } = useSingleFlightMutation({
    mutationFn: () => runBranchUpdate(queryClient, checkout),
  });
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2.5 text-xs"
        disabled={isPending}
        onClick={() => mutate()}
      >
        {isPending ? <Spinner className="size-3.5" /> : <RotateCw className="size-3.5" />}
        {isPending ? "Trying again…" : "Try again"}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
          {errorMessage(error)}
        </p>
      ) : isSuccess && !isPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          Checked again. The problem is still there.
        </p>
      ) : null}
    </div>
  );
}

/** The closed block shows the first line, which often names the cause. */
function ErrorDetails({ text }: { text: string }): ReactElement {
  const lines = text.split("\n").filter((line) => line.trim());
  return (
    <details className="group mt-1 min-w-0 rounded-md border border-border bg-well-40 text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-1.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" aria-hidden="true" />
        <span className="shrink-0 font-medium group-open:text-foreground">Error details</span>
        <span className="min-w-0 truncate group-open:hidden">{lines[0]}</span>
      </summary>
      <p className="max-h-48 select-text overflow-y-auto whitespace-pre-line border-t border-border px-2.5 py-2 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">
        {lines.join("\n")}
      </p>
    </details>
  );
}

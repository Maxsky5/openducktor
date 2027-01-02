import type { Routine, RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  foreignTimeZoneText,
  noNextRunText,
  ROUTINE_RESULT_LABELS,
} from "@openducktor/frontend-core/routines/routine-labels";
import { CalendarClock, TriangleAlert } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Link } from "react-router";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { WORKSPACE_TILE_ON_CARD } from "@/components/layout/workspace-tile-styles";
import { ActionMenu } from "@/components/ui/action-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { routinePath } from "./routine-routes";
import { RoutineRunIcon } from "./routine-run-icon";
import { RoutineScheduleText } from "./routine-schedule-text";
import { RoutineTime } from "./routine-time";
import { type RoutineDialogs, useRoutineCommands } from "./use-routine-commands";

/**
 * The columns of the header and of every row, so they line up. A narrow list shows the next run
 * under the schedule.
 */
const GRID =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)_8.75rem_2.5rem_2rem] items-center gap-x-3 pr-3 pl-4 @min-[56rem]/routines:grid-cols-[minmax(0,1.15fr)_minmax(0,1.2fr)_10rem_minmax(0,1.1fr)_2.5rem_2rem] @min-[56rem]/routines:gap-x-5";
const WIDE_ONLY = "hidden @min-[56rem]/routines:block";
const NARROW_ONLY = "@min-[56rem]/routines:hidden";
const ROW = cn(GRID, "h-15 text-sm");
const SECOND_LINE = "truncate text-xs text-muted-foreground";

function ListHeader(): ReactElement {
  return (
    <div
      aria-hidden="true"
      className={cn(
        GRID,
        "border-b border-border bg-muted/40 py-2 text-xs font-medium text-muted-foreground",
      )}
    >
      <span>Routine</span>
      <span>Schedule</span>
      <span className={WIDE_ONLY}>Next run</span>
      <span>Last run</span>
      <span className="text-center">Active</span>
      <span />
    </div>
  );
}

/** When the Routine runs next, or what stops it. */
function NextRun({
  routine,
  runner,
}: {
  routine: Routine;
  runner: RunnerSummary | undefined;
}): ReactElement {
  const { waiting, nextRunAt, settings } = routine;
  const problem =
    settings.runnerId === null
      ? "Needs a runner"
      : waiting
        ? `Waits for ${runner?.displayName ?? "its runner"}`
        : null;
  if (problem)
    return (
      <span title={problem} className="flex min-w-0 items-center gap-1.5 text-warning-muted">
        {waiting ? (
          <RunnerIcon status={runner?.status} />
        ) : (
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        )}
        <span className="truncate">{problem}</span>
      </span>
    );
  return nextRunAt ? (
    <RoutineTime
      instant={nextRunAt}
      timeZone={settings.schedule.timeZone}
      className="block truncate"
    />
  ) : (
    <span className="block truncate text-muted-foreground">{noNextRunText(routine)}</span>
  );
}

function LastRun({
  routine: { lastRun, settings, cleanupFailure },
}: {
  routine: Routine;
}): ReactElement {
  if (!lastRun) return <span className="truncate text-muted-foreground">No run yet</span>;
  const { result, at, reason } = lastRun;
  const problem = reason?.message ?? cleanupFailure;
  return (
    <div className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5">
      <RoutineRunIcon result={result} />
      <span className="truncate text-xs @min-[56rem]/routines:text-sm">
        {result === "started" ? null : (
          <span className="hidden @min-[56rem]/routines:inline">
            {ROUTINE_RESULT_LABELS[result]} ·{" "}
          </span>
        )}
        <RoutineTime instant={at} timeZone={settings.schedule.timeZone} />
      </span>
      {/* The details show the full text, and both problems when there are two. */}
      {problem ? (
        <span title={problem} className={cn(SECOND_LINE, WIDE_ONLY, "col-start-2")}>
          {reason ? problem : "Cleanup of old sessions failed"}
        </span>
      ) : null}
    </div>
  );
}

type RoutineRowProps = {
  routine: Routine;
  workspace: WorkspaceRecord | undefined;
  runner: RunnerSummary | undefined;
  filterWorkspaceId: string | null;
  dialogs: RoutineDialogs;
};

/** The details of a Routine and the dialogs open over the list, so a row keeps its render. */
const RoutineRow = memo(function RoutineRow({
  routine,
  workspace,
  runner,
  filterWorkspaceId,
  dialogs,
}: RoutineRowProps): ReactElement {
  const { run, edit, remove, activation } = useRoutineCommands(routine, dialogs);
  const { name, schedule } = routine.settings;
  const place = foreignTimeZoneText(schedule.timeZone);
  return (
    <li
      className={cn(
        ROW,
        "relative transition-colors hover:bg-accent/50",
        routine.state !== "active" && "text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <Link
          to={routinePath({ workspaceId: filterWorkspaceId, routineId: routine.id })}
          title={name}
          className="block truncate font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          {name}
        </Link>
        {workspace ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <WorkspaceTile
              workspace={workspace}
              size="xs"
              className={cn("size-4", WORKSPACE_TILE_ON_CARD)}
            />
            <span className="truncate">{workspace.workspaceName}</span>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span title={routine.scheduleText} className="truncate">
          <RoutineScheduleText routine={routine} />
        </span>
        {/* Only a schedule in another time zone than this device names its place. */}
        {place ? <span className={cn(SECOND_LINE, WIDE_ONLY)}>{place}</span> : null}
        <span className={cn("min-w-0 text-xs text-muted-foreground", NARROW_ONLY)}>
          <NextRun routine={routine} runner={runner} />
        </span>
      </div>
      <div className={cn(WIDE_ONLY, "min-w-0")}>
        <NextRun routine={routine} runner={runner} />
      </div>
      <LastRun routine={routine} />
      {/* The controls are above the row link, which covers the row. */}
      <div className="relative flex justify-center">
        {activation ? (
          <Switch
            checked={activation.isActive}
            aria-label={`${name} is active`}
            onCheckedChange={activation.setActive}
          />
        ) : null}
      </div>
      <div className="relative">
        <ActionMenu label={`Actions for ${name}`} commands={[run, edit, remove]} />
      </div>
    </li>
  );
});

export function RoutineList({
  routines,
  workspaces,
  filterWorkspaceId,
  dialogs,
}: {
  routines: readonly Routine[];
  workspaces: readonly WorkspaceRecord[];
  /** The workspace that the list shows, or null for every workspace. */
  filterWorkspaceId: string | null;
  dialogs: RoutineDialogs;
}): ReactElement {
  const { data } = useRunners();
  return (
    <div className="@container/routines overflow-hidden rounded-lg border border-border bg-card">
      <ListHeader />
      <ul aria-label="Routines" className="divide-y divide-border">
        {routines.map((routine) => (
          <RoutineRow
            key={routine.id}
            routine={routine}
            workspace={workspaces.find(({ workspaceId }) => workspaceId === routine.workspaceId)}
            runner={data?.runners.find(({ runnerId }) => runnerId === routine.settings.runnerId)}
            filterWorkspaceId={filterWorkspaceId}
            dialogs={dialogs}
          />
        ))}
      </ul>
    </div>
  );
}

/** The list while it loads, in its own shape. */
export function RoutineListSkeleton(): ReactElement {
  return (
    <div
      role="status"
      aria-label="Loading Routines"
      className="@container/routines overflow-hidden rounded-lg border border-border bg-card"
    >
      <ListHeader />
      <div className="divide-y divide-border">
        {["first", "second", "third"].map((row) => (
          <div key={row} className={ROW}>
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="h-3 w-24 max-w-full" />
            </div>
            <Skeleton className="h-4 w-36 max-w-full" />
            <Skeleton className={cn(WIDE_ONLY, "h-4 w-32 max-w-full")} />
            <Skeleton className="h-4 w-36 max-w-full" />
            <Skeleton className="h-5 w-9 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function EmptyRoutines({ filteredBy }: { filteredBy: string | null }): ReactElement {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-card px-6 py-10 text-center">
      <CalendarClock aria-hidden="true" className="size-6 text-muted-foreground" />
      <p className="text-sm font-medium">
        {filteredBy ? `${filteredBy} has no Routine` : "No Routine yet"}
      </p>
      <p className="max-w-md text-sm text-muted-foreground">
        Create one here, or ask an agent in a session to create it.
      </p>
    </div>
  );
}

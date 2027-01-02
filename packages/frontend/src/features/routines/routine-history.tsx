import {
  type Routine,
  ROUTINE_HISTORY_LIMIT,
  type RoutineRun,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import {
  routineHistoryQueryOptions,
  routineRunsQueryOptions,
} from "@openducktor/frontend-core/queries/routines";
import {
  ROUTINE_RESULT_LABELS,
  routineClock,
  routineDay,
  routineInstantWithZone,
  routineRunNote,
} from "@openducktor/frontend-core/routines/routine-labels";
import { useQuery } from "@tanstack/react-query";
import { History, MessageSquare } from "lucide-react";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { Link } from "react-router";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { WORKSPACE_TILE_ON_CARD } from "@/components/layout/workspace-tile-styles";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { RoutineReadError } from "./routine-read-error";
import { routinePath } from "./routine-routes";
import { RoutineRunIcon } from "./routine-run-icon";
import { RoutineTime } from "./routine-time";
import { type RoutineSessionRef, useOpenRoutineSession } from "./use-open-routine-session";

/** The Routine of a run in the history of all Routines. */
type RunOwner = {
  routine: Routine;
  workspace: WorkspaceRecord | undefined;
  filterWorkspaceId: string | null;
};

const RUN_ROW = "grid items-center gap-x-3 px-4 py-2";
const RUN_CARD = "divide-y divide-border overflow-hidden rounded-lg border border-border bg-card";
const RUN_COLUMNS = {
  one: "grid-cols-[1rem_minmax(0,1fr)_auto]",
  /** A wide history has a column for the workspace, and a narrow one shows it after the name. */
  all: "grid-cols-[1rem_2.75rem_minmax(0,1fr)_auto] @min-[48rem]/runs:grid-cols-[1rem_2.75rem_minmax(0,1fr)_10rem_10rem]",
};

function SessionButton({
  label,
  session,
  onOpen,
}: {
  label: string;
  session: RoutineSessionRef;
  onOpen: (session: RoutineSessionRef) => void;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-mr-2 h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
      onClick={() => onOpen(session)}
    >
      <MessageSquare aria-hidden="true" className="size-3.5" />
      {label}
    </Button>
  );
}

/** What the run is: its Routine in the history of all Routines, and its time in that of one. */
function RunTitle({
  run,
  timeZone,
  owner,
}: {
  run: RoutineRun;
  timeZone: string;
  owner: RunOwner | null;
}): ReactElement {
  const note = routineRunNote(run);
  return (
    <span className="flex min-w-0 items-center gap-x-2">
      {owner ? (
        <Link
          to={routinePath({
            workspaceId: owner.filterWorkspaceId,
            routineId: run.routineId,
            view: "history",
          })}
          title={owner.routine.settings.name}
          className="truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {owner.routine.settings.name}
        </Link>
      ) : null}
      {owner ? (
        <RunWorkspace
          workspace={owner.workspace}
          className="flex shrink-0 @min-[48rem]/runs:hidden"
        />
      ) : (
        <RoutineTime instant={run.at} timeZone={timeZone} className="truncate" />
      )}
      {note ? <span className="shrink-0 text-xs text-muted-foreground">{note}</span> : null}
    </span>
  );
}

function RunWorkspace({
  workspace,
  className,
}: {
  workspace: WorkspaceRecord | undefined;
  className: string;
}): ReactElement {
  return (
    <span className={cn("min-w-0 items-center gap-1.5 text-xs text-muted-foreground", className)}>
      {workspace ? (
        <>
          <WorkspaceTile
            workspace={workspace}
            size="xs"
            className={cn("size-4", WORKSPACE_TILE_ON_CARD)}
          />
          <span className="truncate">{workspace.workspaceName}</span>
        </>
      ) : null}
    </span>
  );
}

const RunRow = memo(function RunRow({
  run,
  timeZone,
  owner,
  onOpen,
}: {
  run: RoutineRun;
  timeZone: string;
  owner: RunOwner | null;
  onOpen: (session: RoutineSessionRef) => void;
}): ReactElement {
  const { at, blockingSession, reason, result, session } = run;
  return (
    <li className={cn(RUN_ROW, RUN_COLUMNS[owner ? "all" : "one"], "text-sm")}>
      <RoutineRunIcon result={result} />
      {/* The day is the title of the part. */}
      {owner ? (
        <time
          dateTime={at}
          title={routineInstantWithZone(at, timeZone)}
          className="text-muted-foreground tabular-nums"
        >
          {routineClock(at)}
        </time>
      ) : null}
      <RunTitle run={run} timeZone={timeZone} owner={owner} />
      {owner ? (
        <RunWorkspace workspace={owner.workspace} className="hidden @min-[48rem]/runs:flex" />
      ) : null}
      <span className="flex h-7 items-center justify-end">
        {session ? (
          <SessionButton
            label={session.archived ? "Open archived session" : "Open session"}
            session={session}
            onOpen={onOpen}
          />
        ) : blockingSession ? (
          <SessionButton label="Open earlier session" session={blockingSession} onOpen={onOpen} />
        ) : null}
      </span>
      {reason ? (
        <p
          className={cn(
            "-col-end-1 pb-1 text-[13px] leading-5 text-muted-foreground wrap-anywhere",
            owner ? "col-start-3" : "col-start-2",
          )}
        >
          {ROUTINE_RESULT_LABELS[result]}. {reason.message}
        </p>
      ) : null}
    </li>
  );
});

/** Runs, newest first, in one part for each day. */
function RunsByDay({
  runs,
  rowOf,
}: {
  runs: readonly RoutineRun[];
  rowOf: (run: RoutineRun) => ReactElement;
}): ReactElement {
  const now = useMinuteClock();
  const days = useMemo(
    () => [...Map.groupBy(runs, ({ at }) => routineDay(at, now)).entries()],
    [now, runs],
  );
  return (
    <div className="@container/runs flex flex-col gap-5">
      {days.map(([day, dayRuns]) => (
        <section key={day} aria-label={day} className="flex flex-col gap-1.5">
          <h3 className="px-1 text-xs font-medium text-muted-foreground">{day}</h3>
          <ul className={RUN_CARD}>{dayRuns.map(rowOf)}</ul>
        </section>
      ))}
    </div>
  );
}

function RunRowSkeletons({ hasClock }: { hasClock: boolean }): ReactElement {
  return (
    <div className={RUN_CARD}>
      {["first", "second", "third"].map((row) => (
        <div key={row} className={cn(RUN_ROW, RUN_COLUMNS[hasClock ? "all" : "one"])}>
          <Skeleton className="size-4 rounded-full" />
          {hasClock ? <Skeleton className="h-4 w-10" /> : null}
          <Skeleton className="h-4 w-44 max-w-full" />
          {hasClock ? <span className="hidden @min-[48rem]/runs:block" /> : null}
          <Skeleton className="h-7 w-24 justify-self-end rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** The history of all Routines while it loads. */
export function AllRoutinesHistorySkeleton(): ReactElement {
  return (
    <div
      role="status"
      aria-label="Loading history"
      className="@container/runs flex flex-col gap-1.5"
    >
      <div className="flex h-4 items-center px-1">
        <Skeleton className="h-3 w-14" />
      </div>
      <RunRowSkeletons hasClock />
    </div>
  );
}

/** The runs of one Routine, newest first. */
export function RoutineHistory({
  routine,
  onOpenSession,
}: {
  routine: Routine;
  /** Runs before a session opens. */
  onOpenSession?: (() => void) | undefined;
}): ReactElement {
  const { workspaceId, id: routineId, settings } = routine;
  const recent = useQuery(routineHistoryQueryOptions(null));
  // The page already has the newest runs, so the details open with them. A full read can only add
  // older runs below.
  const hasNoRun = routine.lastRun === null;
  const known = useMemo(
    () => (hasNoRun ? [] : recent.data?.filter((run) => run.routineId === routineId)),
    [hasNoRun, recent.data, routineId],
  );
  const runs = useQuery({
    ...routineRunsQueryOptions({ workspaceId, routineId }),
    placeholderData: () => (known?.length || hasNoRun ? known : undefined),
  });
  const openSession = useOpenRoutineSession(workspaceId);
  const open = useCallback(
    (session: RoutineSessionRef) => {
      onOpenSession?.();
      openSession(session);
    },
    [onOpenSession, openSession],
  );
  if (runs.error)
    return (
      <RoutineReadError
        message={`The history could not load. ${errorMessage(runs.error)}`}
        isRetrying={runs.isFetching}
        onRetry={() => void runs.refetch()}
      />
    );
  if (runs.isPending)
    return (
      <div role="status" aria-label="Loading history">
        <RunRowSkeletons hasClock={false} />
      </div>
    );
  if (runs.data.length === 0)
    return <p className="text-sm text-muted-foreground">This Routine has no run yet.</p>;
  return (
    <ul className={RUN_CARD}>
      {runs.data.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          timeZone={settings.schedule.timeZone}
          owner={null}
          onOpen={open}
        />
      ))}
    </ul>
  );
}

/** A run with the session opener of its workspace. */
function OwnedRunRow({ run, owner }: { run: RoutineRun; owner: RunOwner }): ReactElement {
  const open = useOpenRoutineSession(owner.routine.workspaceId);
  return (
    <RunRow
      run={run}
      timeZone={owner.routine.settings.schedule.timeZone}
      owner={owner}
      onOpen={open}
    />
  );
}

/**
 * The runs for the history of the Routines page. The page reads them before the history opens, so
 * the history shows at once. The runs can include those of other workspaces than the filter.
 */
export function useRoutinesHistory(filterWorkspaceId: string | null) {
  const all = useQuery(routineHistoryQueryOptions(null));
  // Older runs of one workspace can be past the limit of the read of all workspaces.
  const needsOwnRead =
    filterWorkspaceId !== null &&
    all.data !== undefined &&
    all.data.length >= ROUTINE_HISTORY_LIMIT;
  const own = useQuery({
    ...routineHistoryQueryOptions(filterWorkspaceId),
    enabled: needsOwnRead,
    placeholderData: () => all.data,
  });
  return needsOwnRead ? own : all;
}

/** The runs of all Routines that the page shows, newest first. */
export function AllRoutinesHistory({
  runs,
  routines,
  workspaces,
  filterWorkspaceId,
}: {
  runs: ReturnType<typeof useRoutinesHistory>;
  /** Undefined while they load. Each run takes its name from here. */
  routines: readonly Routine[] | undefined;
  workspaces: readonly WorkspaceRecord[];
  filterWorkspaceId: string | null;
}): ReactElement {
  const owners = useMemo(
    () =>
      new Map(
        routines
          ?.filter(
            ({ workspaceId }) => filterWorkspaceId === null || workspaceId === filterWorkspaceId,
          )
          .map((routine): [string, RunOwner] => [
            routine.id,
            {
              routine,
              workspace: workspaces.find(({ workspaceId }) => workspaceId === routine.workspaceId),
              filterWorkspaceId,
            },
          ]),
      ),
    [filterWorkspaceId, routines, workspaces],
  );
  // The other runs are of other workspaces, or of a Routine that was deleted a moment ago.
  const shown = useMemo(
    () => runs.data?.filter(({ routineId }) => owners.has(routineId)),
    [owners, runs.data],
  );
  if (runs.error)
    return (
      <RoutineReadError
        message={`The history could not load. ${errorMessage(runs.error)}`}
        isRetrying={runs.isFetching}
        onRetry={() => void runs.refetch()}
      />
    );
  if (!shown || !routines) return <AllRoutinesHistorySkeleton />;
  if (shown.length === 0)
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-card px-6 py-10 text-center">
        <History aria-hidden="true" className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium">No run yet</p>
        <p className="text-sm text-muted-foreground">Each run of a Routine shows here.</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      <RunsByDay
        runs={shown}
        rowOf={(run) => <OwnedRunRow key={run.id} run={run} owner={owners.get(run.routineId)!} />}
      />
      {!runs.isPlaceholderData && runs.data && runs.data.length >= ROUTINE_HISTORY_LIMIT ? (
        <p className="text-center text-xs text-muted-foreground">
          These are the newest {ROUTINE_HISTORY_LIMIT} runs. The details of a Routine show its own.
        </p>
      ) : null}
    </div>
  );
}

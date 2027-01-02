import {
  REMOTE_ROUTINES_CAPABILITY,
  type Routine,
  type RunnerSummary,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { preloadRoutines, routinesQueryOptions } from "@openducktor/frontend-core/queries/routines";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { noNextRunText } from "@openducktor/frontend-core/routines/routine-labels";
import {
  currentRoutineCard,
  type RoutineCardView,
  savedRoutineCard,
  type TranscriptRoutine,
} from "@openducktor/frontend-core/sessions/messages/routine-tool-call";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, EllipsisVertical, GitBranch } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { OpenTaskDetailsButton } from "@/components/features/tasks/open-task-details-button";
import { ActionMenu } from "@/components/ui/action-menu";
import { Card, CardTitle } from "@/components/ui/card";
import { Switch, SwitchIndicator } from "@/components/ui/switch";
import { useWorkspaceState } from "@/state";
import { RoutineDetailsSheet } from "./routine-details-sheet";
import { RoutinePromptView } from "./routine-prompt-view";
import { RoutineTime } from "./routine-time";
import { type RoutineDialogs, useRoutineCommands } from "./use-routine-commands";
import { useRoutineDialogs } from "./use-routine-dialogs";

/** The schedule, then the next run or what stops it. */
function RoutineTiming({ view, note }: { view: RoutineCardView; note: string | null }) {
  const { nextRunAt, problem, scheduleKind, scheduleText, timeZone } = view;
  const status =
    note ??
    (problem ? (
      <span className="text-warning-muted">{problem}</span>
    ) : nextRunAt === null ? (
      noNextRunText(view)
    ) : scheduleKind === "once" ? null : (
      <>
        Next run: <RoutineTime instant={nextRunAt} timeZone={timeZone} />
      </>
    ));
  return (
    <p className="flex flex-wrap gap-x-1.5 text-sm text-muted-foreground">
      <span className="text-foreground">
        {scheduleKind === "cron" ? (
          <code className="font-mono text-[13px]">{scheduleText}</code>
        ) : (
          scheduleText
        )}
      </span>
      {status ? (
        <span>
          {/* A narrow card shows the status on its own line. */}
          <span className="hidden @min-[28rem]/routine:inline">· </span>
          {status}
        </span>
      ) : null}
    </p>
  );
}

function CardFact({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  children: string;
}): ReactElement {
  return (
    <li title={`${label}: ${children}`} className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className="sr-only">{label}: </span>
      <span className="truncate">{children}</span>
    </li>
  );
}

function RoutineCardFrame({
  routineId,
  view,
  runnerStatus,
  note = null,
  controls,
  onOpen,
  onPointerEnter,
}: {
  routineId: string;
  view: RoutineCardView;
  runnerStatus: RunnerSummary["status"] | undefined;
  /** Shows in place of the next run. */
  note?: string | null;
  controls: ReactNode;
  onOpen: (() => void) | null;
  onPointerEnter: () => void;
}): ReactElement {
  const runtime = runtimeKindSchema.safeParse(view.runtimeKind);
  return (
    <Card
      className="@container/routine mb-3 min-w-0 max-w-2xl overflow-hidden"
      data-routine-id={routineId}
      onPointerEnter={onPointerEnter}
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-muted-foreground"
        >
          <CalendarClock className="size-4.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Open follows the last word of a name that wraps. */}
          <div className="leading-5.5 wrap-anywhere">
            <CardTitle className="mr-1.5 inline">{view.name}</CardTitle>
            {onOpen ? (
              <OpenTaskDetailsButton label={`Open Routine ${view.name}`} onClick={onOpen} />
            ) : null}
          </div>
          <RoutineTiming view={view} note={note} />
        </div>
        <div className="-mr-1.5 flex h-10 shrink-0 items-center gap-1.5">{controls}</div>
      </div>
      <div className="border-t border-border px-4 py-3">
        <RoutinePromptView prompt={view.promptStart} className="line-clamp-3 text-foreground/90" />
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 border-t border-border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
        <CardFact
          label="Model"
          icon={
            runtime.success ? (
              <AgentRuntimeIcon runtimeKind={runtime.data} className="size-3.5" />
            ) : null
          }
        >
          {view.model}
        </CardFact>
        <CardFact label="Runner" icon={<RunnerIcon status={runnerStatus} />}>
          {view.runner ?? "No runner"}
        </CardFact>
        <CardFact
          label="Work location and target branch"
          icon={<GitBranch aria-hidden="true" className="size-3.5 shrink-0" />}
        >
          {view.place}
        </CardFact>
      </ul>
    </Card>
  );
}

/** The controls until the current Routine is ready. They hold the place of the real ones. */
function PendingControls({ state }: { state: Routine["state"] }): ReactElement {
  return (
    <>
      {state === "completed" ? null : <SwitchIndicator checked={state === "active"} />}
      <span aria-hidden="true" className="flex size-8 items-center justify-center">
        <EllipsisVertical className="size-4 text-muted-foreground" />
      </span>
    </>
  );
}

function RoutineControls({
  routine,
  dialogs,
}: {
  routine: Routine;
  dialogs: RoutineDialogs;
}): ReactElement {
  const { activation, edit, remove, run } = useRoutineCommands(routine, dialogs);
  const { name } = routine.settings;
  return (
    <>
      {activation ? (
        <Switch
          checked={activation.isActive}
          aria-label={`${name} is active`}
          onCheckedChange={activation.setActive}
        />
      ) : null}
      <ActionMenu label={`Actions for ${name}`} commands={[run, edit, remove]} />
    </>
  );
}

/**
 * The Routine of a create or update call. It shows the current Routine with its controls, and what
 * the call saved when the Routine is deleted or cannot load.
 */
export function RoutineCard({ saved }: { saved: TranscriptRoutine }): ReactElement {
  const queryClient = useQueryClient();
  const { workspaces } = useWorkspaceState();
  const { data, isLoading } = useQuery({
    ...routinesQueryOptions(),
    enabled: useHostCapability(REMOTE_ROUTINES_CAPABILITY),
  });
  const runners = useRunners().data?.runners;
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { dialogs, elements } = useRoutineDialogs(workspaces, close);
  const current = data?.find(({ id }) => id === saved.routineId);
  const runner = runners?.find((row) =>
    current ? row.runnerId === current.settings.runnerId : row.displayName === saved.runner,
  );
  return (
    <>
      <RoutineCardFrame
        routineId={saved.routineId}
        view={current ? currentRoutineCard(current, runner?.displayName) : savedRoutineCard(saved)}
        runnerStatus={runner?.status}
        note={data && !current ? "Deleted" : null}
        controls={
          current ? (
            <RoutineControls routine={current} dialogs={dialogs} />
          ) : isLoading ? (
            <PendingControls state={saved.state} />
          ) : null
        }
        onOpen={current || isLoading ? () => setIsOpen(true) : null}
        // The details open with the history.
        onPointerEnter={() => preloadRoutines(queryClient)}
      />
      <RoutineDetailsSheet
        open={isOpen && current !== undefined}
        routine={current ?? null}
        workspace={workspaces.find(({ workspaceId }) => workspaceId === saved.workspaceId)}
        dialogs={dialogs}
        onClose={close}
        onOpenSession={close}
      />
      {elements}
    </>
  );
}

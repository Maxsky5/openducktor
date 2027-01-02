import {
  type Routine,
  ROUTINE_WORK_LOCATION_LABELS,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { canonicalTargetBranch } from "@openducktor/frontend-core/lib/target-branch";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { customAgentRolesQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import {
  formatTimeZone,
  noNextRunText,
  routineMoment,
  routineModelText,
} from "@openducktor/frontend-core/routines/routine-labels";
import { selectedWorkspaceSessionRoleName } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-role-choices";
import { useQuery } from "@tanstack/react-query";
import { CalendarX2, Loader2, TriangleAlert } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { ActionMenu, type MenuCommand } from "@/components/ui/action-menu";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { HeaderChip } from "@/components/ui/header-chip";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { RoutineScheduleText } from "./routine-schedule-text";
import { RoutineTime } from "./routine-time";
import { RoutineHistory } from "./routine-history";
import { RoutinePromptView } from "./routine-prompt-view";
import { type RoutineDialogs, useRoutineCommands } from "./use-routine-commands";

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm wrap-anywhere">{children}</dd>
    </div>
  );
}

function CommandButton({
  command: { label, Icon, run, disabled, busy, reason },
  variant,
  className,
}: {
  command: MenuCommand;
  variant: "default" | "outline";
  className?: string;
}): ReactElement {
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={className}
      disabled={disabled}
      aria-busy={busy}
      title={reason}
      onClick={() => run(null)}
    >
      {busy ? (
        <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />
      ) : (
        <Icon data-icon="inline-start" aria-hidden="true" />
      )}
      {label}
    </Button>
  );
}

function RoutineFacts({ routine }: { routine: Routine }): ReactElement {
  const { settings, nextRunAt } = routine;
  const { model, schedule, customAgentRoleId, sessionsToKeep } = settings;
  const runners = useRunners();
  const roles = useQuery(customAgentRolesQueryOptions());
  const runner = runners.data?.runners.find((row) => row.runnerId === settings.runnerId);
  const roleName = selectedWorkspaceSessionRoleName(roles.data, customAgentRoleId);
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
      <Fact label="Schedule">
        <RoutineScheduleText routine={routine} />
        <span className="block text-xs text-muted-foreground">
          {formatTimeZone(schedule.timeZone)}
        </span>
      </Fact>
      <Fact label="Next run">
        {nextRunAt ? (
          <RoutineTime instant={nextRunAt} timeZone={schedule.timeZone} />
        ) : (
          noNextRunText(routine)
        )}
      </Fact>
      <Fact label="Model">
        <span className="flex items-center gap-1.5">
          <AgentRuntimeIcon runtimeKind={model.runtimeKind} className="size-3.5" />
          {routineModelText(model.runtimeKind, model.modelId, model.variant)}
        </span>
      </Fact>
      <Fact label="Runner">
        {runner ? (
          <RunnerStatus runner={runner} compact className="gap-1.5 text-sm text-foreground" />
        ) : (
          "No runner"
        )}
      </Fact>
      <Fact label="Work location">{ROUTINE_WORK_LOCATION_LABELS[settings.workLocation]}</Fact>
      <Fact label="Target branch">{canonicalTargetBranch(settings.targetBranch)}</Fact>
      <Fact label="Custom role">
        {customAgentRoleId === null
          ? "No role"
          : (roleName ?? (roles.isPending ? "…" : "Deleted role"))}
      </Fact>
      <Fact label="Sessions to keep">{sessionsToKeep ?? "All"}</Fact>
    </dl>
  );
}

/** What stops or delays the Routine now. */
function RoutineNotices({ routine }: { routine: Routine }): ReactElement | null {
  const runners = useRunners();
  const now = useMinuteClock();
  const { waiting, settings, cleanupFailure } = routine;
  const runner = runners.data?.runners.find((row) => row.runnerId === settings.runnerId);
  const notices = [
    settings.runnerId === null &&
      `The runner of this Routine was removed. Select ${routine.state === "paused" ? "Resume" : "Edit"} to choose another runner.`,
    waiting &&
      `Waits for ${runner?.displayName ?? "its runner"}. Due time: ${routineMoment(waiting.dueAt, now)}. Latest start: ${routineMoment(waiting.until, now)}.`,
    cleanupFailure && `OpenDucktor could not archive the older sessions. ${cleanupFailure}`,
  ].filter((notice): notice is string => Boolean(notice));
  return notices.length > 0 ? (
    <div className="flex flex-col gap-2">
      {notices.map((notice) => (
        <Alert key={notice} variant="warning" role="note">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription className="wrap-anywhere">{notice}</AlertDescription>
        </Alert>
      ))}
    </div>
  ) : null;
}

function RoutineDetails({
  routine,
  workspace,
  dialogs,
  onOpenSession,
}: {
  routine: Routine;
  workspace: WorkspaceRecord | undefined;
  dialogs: RoutineDialogs;
  onOpenSession: (() => void) | undefined;
}): ReactElement {
  const { run, edit, pause, remove } = useRoutineCommands(routine, dialogs);
  const { name, prompt } = routine.settings;
  return (
    <>
      <SheetHeader className="flex flex-col gap-3 space-y-0 border-b border-border px-6 pt-3.5 pb-4 pr-14">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SheetTitle className="min-w-0 wrap-anywhere">{name}</SheetTitle>
          {workspace ? (
            <HeaderChip>
              <WorkspaceTile workspace={workspace} size="xs" className="size-4 shadow-none" />
              <span className="truncate">{workspace.workspaceName}</span>
            </HeaderChip>
          ) : null}
        </div>
        <SheetDescription className="sr-only">
          The settings and the history of the Routine.
        </SheetDescription>
        <div className="flex items-center gap-2">
          <CommandButton command={run} variant="default" />
          <CommandButton command={edit} variant="outline" />
          {/* Pause and Resume have one width, so the menu beside them keeps its place. */}
          {pause ? <CommandButton command={pause} variant="outline" className="min-w-24" /> : null}
          <ActionMenu label={`More actions for ${name}`} commands={[remove]} />
        </div>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable]">
        <RoutineNotices routine={routine} />
        <RoutineFacts routine={routine} />
        <section aria-labelledby="routine-prompt" className="flex flex-col gap-2">
          <h3 id="routine-prompt" className="text-sm font-semibold">
            Prompt
          </h3>
          <RoutinePromptView
            prompt={prompt}
            className="max-h-56 overflow-y-auto rounded-lg border border-border bg-card px-4 py-3"
          />
        </section>
        <section aria-labelledby="routine-history" className="flex flex-col gap-2">
          <h3 id="routine-history" className="text-sm font-semibold">
            History
          </h3>
          <RoutineHistory routine={routine} onOpenSession={onOpenSession} />
        </section>
      </div>
    </>
  );
}

/** A link can name a Routine that someone deleted. */
function MissingRoutine(): ReactElement {
  return (
    <div className="m-auto flex flex-col items-center gap-2 px-6 text-center">
      <CalendarX2 aria-hidden="true" className="size-6 text-muted-foreground" />
      <SheetTitle className="text-base">This Routine was deleted</SheetTitle>
      <SheetDescription>Its sessions stay in the session list.</SheetDescription>
    </div>
  );
}

/** The details of the Routine that the address names. */
export function RoutineDetailsSheet({
  open,
  routine,
  workspace,
  dialogs,
  onClose,
  onOpenSession,
}: {
  open: boolean;
  /** Null when no open workspace has the Routine. */
  routine: Routine | null;
  workspace: WorkspaceRecord | undefined;
  dialogs: RoutineDialogs;
  onClose: () => void;
  /** Runs before a session of the history opens. */
  onOpenSession?: () => void;
}): ReactElement {
  // The address names no Routine while the sheet closes, so the sheet keeps what it showed.
  const [shown, setShown] = useState({ routine, workspace });
  if (open && (shown.routine !== routine || shown.workspace !== workspace))
    setShown({ routine, workspace });
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      {/* The sheet takes the focus, so Enter does not start a run. */}
      <SheetContent
        className="gap-0 p-0 outline-none sm:max-w-[680px]"
        onOpenAutoFocus={focusDialogContent}
      >
        {shown.routine ? (
          <RoutineDetails
            routine={shown.routine}
            workspace={shown.workspace}
            dialogs={dialogs}
            onOpenSession={onOpenSession}
          />
        ) : (
          <MissingRoutine />
        )}
      </SheetContent>
    </Sheet>
  );
}

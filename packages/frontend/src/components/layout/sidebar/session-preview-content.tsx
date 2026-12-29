import { useRunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { RunnerOwner } from "@/components/features/runners/runner-owner";
import { checkoutRuntimeRef } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-ref";
import { workspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import type { WorkspaceSession } from "@openducktor/contracts";
import type { RuntimeCatalogRef } from "@openducktor/frontend-core/queries/runtime-catalog";
import { useQuery } from "@tanstack/react-query";
import {
  AlarmClock,
  Archive,
  ArrowUpRight,
  Bot,
  CircleAlert,
  Folder,
  MessagesSquare,
} from "lucide-react";
import { sessionSnoozeText } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import { useMemo, type ReactElement } from "react";
import { WorkflowRailPreview } from "@/components/features/agents/agent-studio-header-workflow-rail";
import { PullRequestLink } from "@/components/features/pull-request-link";
import { TaskHeaderBadges } from "@/components/features/tasks/task-header-badges";
import { TaskIdBadge } from "@/components/features/tasks/task-id-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  buildSessionPreviewModel,
  type SessionPreviewModel,
} from "@/features/session-navigation/session-preview-model";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { agentModelInfoParts } from "@openducktor/frontend-core/lib/agent-model-presentation";
import { statusBadgeClassName } from "@/lib/task-status-presentation";
import { statusLabel } from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";
import { cn } from "@/lib/utils";
import {
  AGENT_SESSION_BACKGROUND_ICON,
  AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} from "@/lib/agent-session-background-styles";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import { runtimeDefinitionsQueryOptions } from "@openducktor/frontend-core/queries/runtime";
import { createHostRuntimeCatalogOperations } from "@openducktor/frontend-core/runtime/runtime-catalog-operations";
import { workspaceSessionWorkingDirectory } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useRuntimeModelCatalogQuery } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { workspaceSessionRoleKindLabel } from "@openducktor/frontend-core/workspace-sessions/workspace-session-role-label";
import {
  sessionEntryRunnerId,
  type SessionNavigationEntry,
  type SessionNavigationSnooze,
  type SessionNavigationWorkspace,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useWorkspaceActivityProjection } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { sessionEntryTimeText } from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import { isSessionEntryWaitingOnBackground } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { SessionEntryRuntimeIcon } from "./session-navigation-parts";
import { SessionPreviewPendingRequests } from "./session-preview-pending-input";
import { useSessionMenu } from "./session-menu-provider";
import { SessionPreviewCommands } from "./session-command-activity";
import {
  useClientConnection,
  useHostClient,
} from "@openducktor/frontend-core/connection/client-connection-react";
import { SESSION_MENU_LABELS } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";

export function SessionPreviewContent({
  entry,
  titleId,
  onOpen,
  onOpenDialog,
  onCloseAutoFocus,
}: {
  entry: SessionNavigationEntry;
  titleId: string;
  onOpen: (target?: SessionNavigationTarget) => void;
  onOpenDialog: () => void;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const projection = useWorkspaceActivityProjection(
    entry.workspace.workspaceId,
    sessionEntryRunnerId(entry),
  );
  const details = useMemo(() => buildSessionPreviewModel(entry, projection), [entry, projection]);
  const selectedRole = entry.target.kind === "task_session" ? entry.target.role : null;
  const selectedStepId = details.steps.find((step) => step.role === selectedRole)?.id ?? null;
  const task = entry.context.kind === "task" ? entry.context.task : null;
  const time = useMinuteClockLabel((now) => sessionEntryTimeText(entry, now));
  // The header names a runner with a problem, which is why the status is unavailable.
  const runnerProblem = useRunnerIdentity(sessionEntryRunnerId(entry))?.problem;
  const unavailable = entry.status.kind === "unavailable" ? entry.status.reason : null;
  const statusIssue = unavailable && runnerProblem ? null : (unavailable ?? entry.fault);
  return (
    <>
      <SessionPreviewHeader
        entry={entry}
        titleId={titleId}
        onOpenDialog={onOpenDialog}
        onCloseAutoFocus={onCloseAutoFocus}
      />
      <div className="space-y-3 border-t border-border px-4 py-3">
        {task ? (
          <section aria-label="Role lane">
            <WorkflowRailPreview
              steps={details.steps}
              selectedStepId={selectedStepId}
              onStepSelect={(stepId) => {
                const step = details.steps.find((entry) => entry.id === stepId);
                const target = step?.role ? details.roleTargets.get(step.role) : undefined;
                if (target) onOpen(target);
              }}
            />
          </section>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <SessionPreviewModelDetails entry={entry} model={details.model} />
          <SessionPreviewCommands entry={entry} />
        </div>
        {isSessionEntryWaitingOnBackground(entry) ? <SessionPreviewBackgroundStatus /> : null}
        {entry.snooze ? <SessionPreviewSnooze snooze={entry.snooze} /> : null}
        {statusIssue ? (
          <p
            role="alert"
            className="rounded-md border border-warning-border bg-warning-surface p-2 text-xs text-warning-muted"
          >
            {statusIssue}
          </p>
        ) : null}
        <SessionPreviewInput entry={entry} pending={details.pending} />
      </div>
      <footer className="flex items-center gap-3 border-t border-border bg-muted/30 px-4 py-1.5">
        <div className="min-w-0 flex-1 text-[10px] leading-4 text-muted-foreground">
          {time ? <p>{time}</p> : null}
        </div>
        <Button
          variant="ghost"
          size="xs"
          className="h-6 shrink-0 gap-1 px-1.5 text-[11px]"
          onClick={() => onOpen()}
        >
          {entry.context.kind === "workspace_draft" ? "Open draft" : "Open session"}
          <ArrowUpRight className="size-3.5" />
        </Button>
      </footer>
    </>
  );
}

function SessionPreviewBackgroundStatus(): ReactElement {
  const BackgroundIcon = AGENT_SESSION_BACKGROUND_ICON;
  return (
    <p className={cn("flex items-center gap-1.5 text-xs", AGENT_SESSION_BACKGROUND_TEXT_CLASS)}>
      <BackgroundIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {AGENT_SESSION_BACKGROUND_DESCRIPTION}
    </p>
  );
}

function SessionPreviewSnooze({ snooze }: { snooze: SessionNavigationSnooze }): ReactElement {
  const text = useMinuteClockLabel((now) => sessionSnoozeText(snooze, now));
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <AlarmClock className="size-3.5 shrink-0" aria-hidden="true" />
      {text}
    </p>
  );
}

function SessionPreviewWorkingDirectory({
  workspace,
  session,
}: {
  workspace: SessionNavigationWorkspace;
  session: WorkspaceSession;
}): ReactElement {
  return (
    <div
      role="group"
      aria-label="Working directory"
      className="flex items-start gap-1.5 text-xs text-muted-foreground"
    >
      <Folder className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-all">
        {workspaceSessionWorkingDirectory(workspace, session) ?? "Working directory unavailable"}
      </span>
    </div>
  );
}

function SessionPreviewHeader({
  entry,
  titleId,
  onOpenDialog,
  onCloseAutoFocus,
}: {
  entry: SessionNavigationEntry;
  titleId: string;
  onOpenDialog: () => void;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const task = entry.context.kind === "task" ? entry.context.task : null;
  const workspaceSession = entry.context.kind === "workspace" ? entry.context.session : null;
  const workspaceDraft = entry.context.kind === "workspace_draft" ? entry.context : null;
  const sessionRole = workspaceSession?.roleSnapshot;
  const runnerId = sessionEntryRunnerId(entry);
  const runner = runnerId ? (
    <RunnerOwner runnerId={runnerId} pending={!!task?.pendingRunnerId} expanded />
  ) : null;
  return (
    <header className="space-y-3 p-4 pb-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id={titleId} className="text-base font-semibold leading-snug text-foreground">
            {entry.title}
          </h3>
          {workspaceDraft ? (
            <Badge variant="outline" className="text-[11px]">
              {workspaceDraft.isStarting ? "Starting draft" : "Draft session"}
            </Badge>
          ) : null}
          {task ? (
            <div className="flex min-h-6 flex-wrap content-start items-center gap-x-3 gap-y-1 pt-1.5">
              <TaskIdBadge taskId={task.id} className="max-w-full" />
              {runner}
            </div>
          ) : null}
          {sessionRole ? (
            <div
              role="group"
              aria-label={workspaceSessionRoleKindLabel(sessionRole)}
              className="flex items-start gap-1.5 text-xs font-medium text-muted-foreground"
            >
              <Bot className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{sessionRole.name}</span>
            </div>
          ) : null}
          {task ? null : runner}
          {workspaceSession ? (
            <SessionPreviewWorkingDirectory
              workspace={entry.workspace}
              session={workspaceSession}
            />
          ) : null}
        </div>
        {task ? (
          <Badge
            variant="outline"
            className={cn("shrink-0", statusBadgeClassName(task.sharedState))}
          >
            {statusLabel(task.sharedState)}
          </Badge>
        ) : null}
        {workspaceSession ? (
          <SessionPreviewArchiveButton
            workspace={entry.workspace}
            record={workspaceSession}
            onOpenDialog={onOpenDialog}
            onCloseAutoFocus={onCloseAutoFocus}
          />
        ) : null}
      </div>
      {task ? (
        <div aria-label="Task details">
          <TaskHeaderBadges task={task} />
        </div>
      ) : null}
      {workspaceSession?.pullRequest ? (
        <PullRequestLink pullRequest={workspaceSession.pullRequest} />
      ) : null}
    </header>
  );
}

function SessionPreviewArchiveButton({
  workspace,
  record,
  onOpenDialog,
  onCloseAutoFocus,
}: {
  workspace: SessionNavigationWorkspace;
  record: WorkspaceSession;
  onOpenDialog: () => void;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const { requestDialog } = useSessionMenu();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-7 text-muted-foreground hover:text-foreground"
      aria-label={SESSION_MENU_LABELS.archive}
      title={SESSION_MENU_LABELS.archive}
      onClick={() => {
        onOpenDialog();
        requestDialog({ action: "archive", workspace, record, onCloseAutoFocus });
      }}
    >
      <Archive className="size-4" aria-hidden="true" />
    </Button>
  );
}

function resolveSessionPreviewRuntimeRef(
  entry: SessionNavigationEntry,
  draftModel: SessionPreviewModel["model"],
): RuntimeCatalogRef | null {
  if (entry.target.kind === "task_session") {
    const { runnerId, runtimeKind, workingDirectory } = entry.target.identity;
    const ref: RuntimeCatalogRef = {
      runnerId,
      workspaceId: entry.workspace.workspaceId,
      runtimeKind,
      workingDirectory,
    };
    if (entry.runtimeProfileId) ref.runtimeProfileId = entry.runtimeProfileId;
    return ref;
  }
  if (entry.context.kind === "workspace") {
    const { runnerId, runtimeKind, runtimeProfileId, executionTarget } = entry.context.session;
    const ref: RuntimeCatalogRef = {
      runnerId,
      workspaceId: entry.workspace.workspaceId,
      runtimeKind,
      workingDirectory: executionTarget.workingDirectory,
    };
    if (runtimeProfileId) ref.runtimeProfileId = runtimeProfileId;
    return ref;
  }
  const checkout = workspaceCheckoutRef(
    entry.workspace,
    entry.context.kind === "workspace_draft" ? entry.context.runnerId : undefined,
  );
  if (entry.context.kind === "workspace_draft" && draftModel?.runtimeKind && checkout) {
    return checkoutRuntimeRef(checkout, {
      runtimeKind: draftModel.runtimeKind,
      runtimeProfileId: draftModel.runtimeProfileId,
    });
  }
  return null;
}

function SessionPreviewModelDetails({
  entry,
  model,
}: {
  entry: SessionNavigationEntry;
  model: SessionPreviewModel["model"];
}): ReactElement {
  const connection = useClientConnection();
  const hostClient = useHostClient();
  const { loadRuntimeCatalog } = useMemo(
    () => createHostRuntimeCatalogOperations(hostClient),
    [hostClient],
  );
  const draftModel =
    entry.context.kind === "workspace_draft"
      ? (connection.drafts.newWorkspaceSessions.getDraft(entry.context.draftId)?.options
          .selectedModel ?? null)
      : null;
  const effectiveModel = model ?? draftModel;
  const runtimeRef = resolveSessionPreviewRuntimeRef(entry, draftModel);
  const owner = useRunnerSelection(entry.workspace, null, runtimeRef?.runnerId);
  const modelCatalog = useRuntimeModelCatalogQuery({
    runtimeRef,
    loadRuntimeCatalog,
    enabled: effectiveModel !== null && owner.ready,
    describedModel: effectiveModel,
  });
  let infoParts: string[];
  if (!effectiveModel) infoParts = ["Model not recorded"];
  else if (modelCatalog.isLoading) infoParts = ["Loading model details…"];
  else infoParts = agentModelInfoParts(effectiveModel, modelCatalog.catalog);
  const label = infoParts.join(" · ");
  return (
    <div aria-label="Session configuration" className="min-w-0 flex-1 space-y-1.5">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <SessionEntryRuntimeIcon entry={entry} />
        <span className="min-w-0 truncate" title={label}>
          {label}
        </span>
      </div>
      {modelCatalog.error ? (
        <p role="alert" className="text-xs text-destructive-muted">
          Could not load model details: {modelCatalog.error}
        </p>
      ) : null}
    </div>
  );
}

/** The pending questions and permission requests of an entry, with forms to reply in place. */
export function SessionPreviewInput({
  entry,
  pending,
}: {
  entry: SessionNavigationEntry;
  pending: SessionPreviewModel["pending"];
}): ReactElement | null {
  const definitions = useQuery({
    ...runtimeDefinitionsQueryOptions(),
    enabled: pending.length > 0,
  });
  if (pending.length > 0)
    return (
      <section aria-label="Reply without opening the session" className="space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-warning-muted">
          <MessagesSquare className="size-3.5" />
          Reply here
        </div>
        {definitions.error ? (
          <p role="alert" className="text-xs text-destructive-muted">
            {definitions.error.message}
          </p>
        ) : null}
        {pending.map((input) => (
          <SessionPreviewPendingRequests
            key={agentSessionIdentityKey(input.ref)}
            input={input}
            workspaceId={entry.workspace.workspaceId}
            runtimeDefinitions={definitions.data ?? []}
          />
        ))}
      </section>
    );
  if (entry.attention.includes("blocked"))
    return (
      <p className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-surface p-3 text-xs text-warning-muted">
        <CircleAlert className="mt-0.5 size-4 shrink-0" />
        This task is blocked. Open the session to review the blocker.
      </p>
    );
  return null;
}

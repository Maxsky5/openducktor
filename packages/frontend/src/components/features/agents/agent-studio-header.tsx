import { type ReactElement, type ReactNode, useCallback, useState } from "react";
import { ArrowUpRightFromSquare } from "lucide-react";
import { ShortcutText } from "@/features/shortcuts/shortcut-controls";
import { TaskServerPortsMenu } from "@/components/features/processes/task-server-links";
import { PullRequestLink } from "@/components/features/pull-request-link";
import { TaskIdBadge } from "@/components/features/tasks/task-id-badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { SessionPageHeader } from "./session-page-header";
import type { AgentStudioHeaderModel } from "./agent-studio-header.types";
import { QuickActionsMenu } from "./agent-studio-header-quick-actions";
import { canOpenQuickActionsMenu } from "./agent-studio-header-quick-actions-availability";
import { SessionHistoryMenu } from "./agent-studio-header-session-history";

export type { AgentRoleOption, AgentStudioHeaderModel } from "./agent-studio-header.types";

type HeaderTitleProps = {
  taskTitle: string | null;
  taskId: string | null;
  onOpenTaskDetails: (() => void) | null;
};

/** The task title and ID of the Agent Studio header. It reads no context. */
export function AgentStudioHeaderTitle({
  taskTitle,
  taskId,
  onOpenTaskDetails,
}: HeaderTitleProps): ReactElement {
  const title = taskTitle?.trim() || "Task session";
  const id = taskId?.trim() || null;
  const canOpenTaskDetails = Boolean(id && onOpenTaskDetails);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <h2 className="min-w-0 flex-1 text-sm font-semibold leading-5" aria-label={title}>
        {canOpenTaskDetails ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-1.5 h-7 w-full justify-start gap-1.5 px-1.5 text-sm font-semibold"
                aria-label="Open task details"
                onClick={() => onOpenTaskDetails?.()}
              >
                <span className="truncate">{title}</span>
                <ArrowUpRightFromSquare className="size-3 shrink-0 text-muted-foreground" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" className="max-w-96">
              <p className="font-medium">{title}</p>
              <p className="text-xs opacity-75">
                <ShortcutText id="task-details">Open task details · {id}</ShortcutText>
              </p>
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className="block truncate">{title}</span>
        )}
      </h2>
      {id ? (
        <TaskIdBadge
          shortcutAvailable
          taskId={id}
          className="shrink-0 [&_button]:size-7 @max-[1000px]/session-header:[&>span]:hidden @max-[480px]/session-header:hidden"
        />
      ) : null}
    </div>
  );
}

function AgentStudioQuickActionsMenu({
  canOpenActionsMenu,
  model,
}: {
  canOpenActionsMenu: boolean;
  model: AgentStudioHeaderModel;
}): ReactElement {
  const workflowActions = useTaskWorkflowActions();
  const [isQuickActionsMenuOpen, setIsQuickActionsMenuOpen] = useState(false);
  const effectiveQuickActionsMenuOpen = isQuickActionsMenuOpen && canOpenActionsMenu;

  const handleQuickActionsMenuOpenChange = useCallback(
    (isOpen: boolean): void => {
      setIsQuickActionsMenuOpen(isOpen && canOpenActionsMenu);
    },
    [canOpenActionsMenu],
  );

  return (
    <QuickActionsMenu
      workflowId={model.taskWorkflowId}
      canOpenActionsMenu={canOpenActionsMenu}
      workflowSteps={model.workflowSteps}
      isOpen={effectiveQuickActionsMenuOpen}
      onOpenChange={handleQuickActionsMenuOpenChange}
      agentStudioReady={model.agentStudioReady}
      isCreatingSession={model.isCreatingSession}
      options={model.quickActions}
      primaryAction={model.primaryQuickAction}
      sessionCreateOptions={model.sessionCreateOptions}
      onQuickAction={model.onQuickAction}
      onQuickActionIntent={(option) => {
        if (option.kind === "task_action" && model.taskId)
          workflowActions?.onActionIntent(model.taskId, option.taskAction);
      }}
      onPrepareMessageFirstSession={model.onPrepareMessageFirstSession}
      onResolveGitConflictQuickAction={model.onResolveGitConflictQuickAction}
    />
  );
}

export function AgentStudioHeader({
  model,
  mcpControl = null,
  repoActions,
  viewControls,
  openIn,
}: {
  model: AgentStudioHeaderModel;
  mcpControl?: ReactNode;
  repoActions: ReactNode;
  viewControls: ReactNode;
  openIn: ReactNode;
}): ReactElement {
  const canOpenActionsMenu = canOpenQuickActionsMenu({
    agentStudioReady: model.agentStudioReady,
    isCreatingSession: model.isCreatingSession,
    options: model.quickActions,
    primaryAction: model.primaryQuickAction,
    sessionCreateOptions: model.sessionCreateOptions,
    onResolveGitConflictQuickAction: model.onResolveGitConflictQuickAction,
  });
  const quickActionsMenuStateKey = canOpenActionsMenu
    ? "quick-actions-available"
    : "quick-actions-unavailable";

  return (
    <SessionPageHeader
      title={
        <AgentStudioHeaderTitle
          taskTitle={model.taskTitle}
          taskId={model.taskId}
          onOpenTaskDetails={model.onOpenTaskDetails}
        />
      }
      actions={
        <>
          <TaskServerPortsMenu taskId={model.taskId} className="shrink-0" />
          {model.pullRequest ? (
            <PullRequestLink pullRequest={model.pullRequest} className="shrink-0" />
          ) : null}
          {mcpControl}
          {repoActions}
          <SessionHistoryMenu
            selector={model.sessionSelector}
            agentStudioReady={model.agentStudioReady}
          />
          <AgentStudioQuickActionsMenu
            key={quickActionsMenuStateKey}
            canOpenActionsMenu={canOpenActionsMenu}
            model={model}
          />
        </>
      }
      openIn={openIn}
      viewControls={viewControls}
    />
  );
}

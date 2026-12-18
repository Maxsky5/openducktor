import {
  isKanbanTaskCreationDisabled,
  taskCreationBlockedReason,
} from "@openducktor/frontend-core/tasks/board/task-creation-availability";
import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { Columns3, Plus, SlidersHorizontal } from "lucide-react";
import type { ReactElement } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { Button } from "@/components/ui/button";
import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { useActiveWorkspace, useChecksState } from "@/state/app-state-provider";

type KanbanBoardEmptyStateProps = {
  creationBlockedReason?: string | null;
  isTaskCreationDisabled?: boolean;
  onCreateTask?: (() => void) | undefined;
  onOpenKanbanSettings?: (() => void) | undefined;
};

/**
 * Shown when hidden empty columns leave no lanes on an unfiltered board.
 */
export function KanbanBoardEmptyState({
  creationBlockedReason = null,
  isTaskCreationDisabled = false,
  onCreateTask,
  onOpenKanbanSettings,
}: KanbanBoardEmptyStateProps): ReactElement {
  return (
    <div className="flex min-h-full w-full items-center justify-center pr-4">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Columns3 className="size-5" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold text-foreground">No tasks to show</h3>
          <p className="text-sm text-muted-foreground">
            {isTaskCreationDisabled
              ? "Empty columns are hidden. Adjust Kanban settings to show empty columns or older Done tasks."
              : "Empty columns are hidden. Create a task, or adjust Kanban settings to show empty columns or older Done tasks."}
          </p>
          {creationBlockedReason ? (
            <p className="pt-1 text-xs text-warning-muted">{creationBlockedReason}</p>
          ) : null}
        </div>
        {onCreateTask || onOpenKanbanSettings ? (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {onCreateTask ? (
              <ShortcutButton
                shortcutId="new-task"
                type="button"
                disabled={isTaskCreationDisabled}
                title={creationBlockedReason ?? undefined}
                aria-description={creationBlockedReason ?? undefined}
                onClick={onCreateTask}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                New task
              </ShortcutButton>
            ) : null}
            {onOpenKanbanSettings ? (
              <Button type="button" variant="outline" onClick={onOpenKanbanSettings}>
                <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
                Kanban settings
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Connects the empty-board state to workspace task-store checks and Settings only while mounted,
 * so populated boards do not re-render when diagnostic checks update.
 */
export function KanbanPageEmptyState(): ReactElement {
  const activeWorkspace = useActiveWorkspace();
  const { taskStoreCheck } = useChecksState();
  const { onCreateTask } = useRequiredTaskWorkflowActions();
  const { openSettings } = useSettingsModal();
  const creationBlockedReason = taskCreationBlockedReason(taskStoreCheck);
  const isTaskCreationDisabled = isKanbanTaskCreationDisabled(activeWorkspace, taskStoreCheck);

  return (
    <KanbanBoardEmptyState
      creationBlockedReason={creationBlockedReason}
      isTaskCreationDisabled={isTaskCreationDisabled}
      onCreateTask={() => onCreateTask()}
      onOpenKanbanSettings={() => openSettings({ deepLink: { kind: "global", section: "kanban" } })}
    />
  );
}

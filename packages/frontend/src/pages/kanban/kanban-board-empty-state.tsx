import {
  isKanbanTaskCreationDisabled,
  taskCreationBlockedReason,
} from "@openducktor/frontend-core/tasks/board/task-creation-availability";
import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { Columns3, Plus, SlidersHorizontal } from "lucide-react";
import type { ReactElement } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal-context";
import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { useActiveWorkspace, useChecksState } from "@/state/app-state-provider";

/**
 * Shown when hidden empty columns leave no lanes on an unfiltered board. Mounted only in that
 * state so populated boards do not subscribe to workspace diagnostic checks.
 */
export function KanbanBoardEmptyState(): ReactElement {
  const activeWorkspace = useActiveWorkspace();
  const { taskStoreCheck } = useChecksState();
  const { onCreateTask } = useRequiredTaskWorkflowActions();
  const { openSettings } = useSettingsModal();
  const creationBlockedReason = taskCreationBlockedReason(taskStoreCheck);
  const isTaskCreationDisabled = isKanbanTaskCreationDisabled(activeWorkspace, taskStoreCheck);

  return (
    <div className="flex w-full justify-center pr-4 pt-[clamp(3.5rem,18vh,10rem)]">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 pb-14 text-center">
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
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <ShortcutButton
            shortcutId="new-task"
            type="button"
            disabled={isTaskCreationDisabled}
            title={creationBlockedReason ?? undefined}
            aria-description={creationBlockedReason ?? undefined}
            onClick={() => onCreateTask()}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            New task
          </ShortcutButton>
          <ShortcutButton
            shortcutId="settings:kanban"
            title="Kanban settings"
            type="button"
            variant="outline"
            onClick={() => openSettings({ deepLink: { kind: "global", section: "kanban" } })}
          >
            <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
            Kanban settings
          </ShortcutButton>
        </div>
      </div>
    </div>
  );
}

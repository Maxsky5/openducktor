import { ShortcutButton, ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useTaskDetailsShortcuts } from "./use-task-details-shortcuts";
import { useRef } from "react";
import {
  type TaskWorkflowAction,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  type CoreTaskAction,
  coreTaskActions,
  REMOVE_WORKTREE_ACTION,
} from "@openducktor/frontend-core/tasks/workflow/core-task-actions";
import type { TaskActionTarget } from "@openducktor/frontend-core/tasks/workflow/task-dialog-reads";
import { PencilLine, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { coreTaskActionMenuItem } from "@/components/features/kanban/task-action-ui";
import { TaskWorkflowActionGroup } from "@/components/features/kanban/task-workflow-action-group";
import { Button } from "@/components/ui/button";
import { SheetFooter } from "@/components/ui/sheet";

export type TaskDetailsSheetFooterProps = {
  task: TaskCard;
  onOpenChange: (open: boolean) => void;
  onEdit?: (taskId: string) => void;
  includeActions?: readonly TaskWorkflowAction[];
  hasActiveSession?: boolean;
  activeSessionRole?: AgentRole;
  historicalSessionRoles?: readonly AgentRole[];
  onWorkflowAction?: (action: TaskWorkflowAction) => void;
  /** Shows Close Task and Reset Task, which OpenDucktor gives every task. */
  onCoreTaskAction?: (action: CoreTaskAction) => void;
  /** Shows Remove Worktree. The sheet passes it only while a closed task keeps its worktree. */
  onRemoveWorktreeSelect?: () => void;
  onDeleteSelect?: () => void;
  /** Runs before a click on an action, to start the reads of its dialog. */
  onActionIntent?: ((target: TaskActionTarget) => void) | undefined;
};

const deleteMenuActions = (
  onDeleteSelect: (() => void) | undefined,
  onIntent: (() => void) | undefined,
) =>
  onDeleteSelect
    ? [
        {
          id: "delete-task",
          label: "Delete Task",
          icon: <Trash2 className="size-3.5" />,
          variant: "destructiveGhost" as const,
          onSelect: onDeleteSelect,
          onIntent,
        },
      ]
    : [];

// The footer maps each host workflow action and session state to one button set.
// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function
export function TaskDetailsSheetFooter(props: TaskDetailsSheetFooterProps): ReactElement {
  const {
    task,
    onOpenChange,
    onEdit,
    includeActions,
    hasActiveSession = false,
    activeSessionRole,
    historicalSessionRoles,
    onWorkflowAction,
    onCoreTaskAction,
    onRemoveWorktreeSelect,
    onDeleteSelect,
    onActionIntent,
  } = props;
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useTaskDetailsShortcuts(root, props);
  const extraMenuActions = [
    ...(onCoreTaskAction
      ? coreTaskActions(task).map((action) =>
          coreTaskActionMenuItem(
            action,
            () => onCoreTaskAction(action),
            () => onActionIntent?.({ kind: "core", action }),
          ),
        )
      : []),
    ...(onRemoveWorktreeSelect
      ? [coreTaskActionMenuItem(REMOVE_WORKTREE_ACTION, onRemoveWorktreeSelect)]
      : []),
    ...deleteMenuActions(onDeleteSelect, () => onActionIntent?.({ kind: "delete" })),
  ];

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <SheetFooter ref={root} className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {onEdit ? (
            <ShortcutButton
              shortcutId="task-edit"
              type="button"
              variant="outline"
              onClick={() => onEdit(task.id)}
            >
              <PencilLine className="size-4" />
              Edit
            </ShortcutButton>
          ) : null}
        </div>

        {includeActions && onWorkflowAction ? (
          <TaskWorkflowActionGroup
            shortcutsAvailable
            task={task}
            includeActions={includeActions}
            hasActiveSession={hasActiveSession}
            {...(activeSessionRole ? { activeSessionRole } : {})}
            {...(historicalSessionRoles ? { historicalSessionRoles } : {})}
            onAction={onWorkflowAction}
            onActionIntent={(action) => onActionIntent?.({ kind: "workflow", action })}
            menuAlign="end"
            className="min-w-[240px] justify-end"
            primaryClassName="font-semibold"
            emptyLabel="No available workflow action"
            hideWhenEmpty
            {...(extraMenuActions.length > 0 ? { extraMenuActions } : {})}
          />
        ) : null}
      </SheetFooter>
    </ShortcutScope>
  );
}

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
import { transferLabel } from "@openducktor/frontend-core/queries/runner-transfer";
import { ArrowRightLeft, PencilLine, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { coreTaskActionMenuItem } from "@/components/features/kanban/task-action-ui";
import { TaskWorkflowActionGroup } from "@/components/features/kanban/task-workflow-action-group";
import { Button } from "@/components/ui/button";
import { SheetFooter } from "@/components/ui/sheet";

export type TaskDetailsSheetFooterProps = {
  moveLabel?: string | undefined;
  onMove?: (() => void) | undefined;
  task: TaskCard;
  onOpenChange: (open: boolean) => void;
  onEdit?: (taskId: string) => void;
  includeActions: readonly TaskWorkflowAction[];
  hasActiveSession?: boolean;
  activeSessionRole?: AgentRole | undefined;
  historicalSessionRoles?: readonly AgentRole[];
  onWorkflowAction: (action: TaskWorkflowAction) => void;
  /** Shows Close Task and Reset Task, which OpenDucktor gives every task. */
  onCoreTaskAction?: (action: CoreTaskAction) => void;
  /** Shows Remove Worktree. The sheet passes it only while a closed task keeps its worktree. */
  onRemoveWorktreeSelect?: (() => void) | undefined;
  onDeleteSelect?: () => void;
};

const deleteMenuActions = (onDeleteSelect: (() => void) | undefined) =>
  onDeleteSelect
    ? [
        {
          id: "delete-task",
          label: "Delete Task",
          icon: <Trash2 className="size-3.5" />,
          variant: "destructiveGhost" as const,
          onSelect: onDeleteSelect,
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
  } = props;
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useTaskDetailsShortcuts(root, props);
  const move = props.onMove;
  const extraMenuActions = [
    ...(move && task.runnerId && task.status !== "closed"
      ? [
          {
            id: "move-runner",
            variant: "ghost" as const,
            label: props.moveLabel ?? transferLabel,
            icon: <ArrowRightLeft className="size-3.5" />,
            onSelect: move,
          },
        ]
      : []),
    ...(onCoreTaskAction
      ? coreTaskActions(task).map((action) =>
          coreTaskActionMenuItem(action, () => onCoreTaskAction(action)),
        )
      : []),
    ...(onRemoveWorktreeSelect
      ? [coreTaskActionMenuItem(REMOVE_WORKTREE_ACTION, onRemoveWorktreeSelect)]
      : []),
    ...deleteMenuActions(onDeleteSelect),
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

        <TaskWorkflowActionGroup
          shortcutsAvailable
          task={task}
          includeActions={includeActions}
          hasActiveSession={hasActiveSession}
          {...(activeSessionRole ? { activeSessionRole } : {})}
          {...(historicalSessionRoles ? { historicalSessionRoles } : {})}
          onAction={onWorkflowAction}
          className="min-w-[240px] justify-end"
          primaryClassName="font-semibold"
          extraMenuActions={extraMenuActions}
        />
      </SheetFooter>
    </ShortcutScope>
  );
}

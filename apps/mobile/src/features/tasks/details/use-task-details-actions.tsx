import {
  transferLabel,
  useTransferProgress,
  phaseLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import type { AgentSessionRecord, WorkspaceRecord } from "@openducktor/contracts";
import {
  TasksStateContext,
  useRequiredContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  deriveActiveTaskSessionContextByTaskId,
  buildTaskSessionsByTaskId,
} from "@openducktor/frontend-core/tasks/board/kanban-board-sessions";
import type { TaskReadState } from "@openducktor/frontend-core/tasks/details/use-task-close-impact";
import { useTaskRemoveWorktreeConfirmDialog } from "@openducktor/frontend-core/tasks/details/use-task-remove-worktree-confirm-dialog";
import { type ResolvedTaskCard as TaskCard, type TaskWorkflowAction } from "@openducktor/workflows";
import { useNavigation } from "expo-router";
import { type ReactElement, useCallback, useEffect, useMemo, useRef } from "react";
import { TaskRemoveWorktreeConfirm } from "@/features/workflow/close/task-remove-worktree-confirm";
import { useTaskActions } from "@/features/workflow/use-task-actions";
import { TaskActionsMenu } from "./task-actions-panel";
import {
  resolveTaskDetailsActions,
  type TaskDetailsAction,
  taskDetailsMenuChoice,
  taskDetailsMenuItems,
} from "./task-details-model";
import { closeScreen } from "@/navigation/close-screen";

type SessionSummaries = Parameters<typeof buildTaskSessionsByTaskId>[0];

type TaskDetailsActionsView = {
  primary: TaskDetailsAction | null;
  runAction: (action: TaskWorkflowAction) => void;
  menu: ReactElement;
  transferPhase: string | null;
  /** The failed worktree read of a closed task, with its retry. */
  worktreeReadError: TaskReadState | null;
  confirmations: ReactElement;
};

/**
 * The workflow actions of task details: the prominent action, the actions menu, and their
 * confirmations. The details own the worktree removal, since only they read the worktree of a
 * closed task.
 */
export function useTaskDetailsActions({
  workspace,
  task,
  tasks,
  summaries,
  records,
  scopeReady,
  confirmClose,
  showUnlink,
  unlinking,
  embedded,
  onDeleteStarted,
  onDeleteSettled,
}: {
  workspace: WorkspaceRecord;
  task: TaskCard;
  tasks: TaskCard[];
  summaries: SessionSummaries;
  /** Undefined until the session history of the task loads. */
  records: readonly AgentSessionRecord[] | undefined;
  /** The selected workspace is the workspace of the task. */
  scopeReady: boolean;
  confirmClose: boolean;
  showUnlink: boolean;
  unlinking: boolean;
  embedded: boolean;
  onDeleteStarted: () => void;
  onDeleteSettled: () => void;
}): TaskDetailsActionsView {
  const navigation = useNavigation();
  const { unlinkPullRequest, removeTaskWorktree } = useRequiredContext(
    TasksStateContext,
    "useTaskDetailsActions",
  );
  // The worktree reads use the selected workspace, so they wait until it is this one.
  const removeWorktree = useTaskRemoveWorktreeConfirmDialog({
    task,
    enabled: scopeReady,
    run: removeTaskWorktree,
  });
  const { runAction, confirm, confirmations } = useTaskActions({
    workspace,
    tasks,
    outcome: {
      onStarted: (request) => {
        if (request.action === "delete") onDeleteStarted();
      },
      onSucceeded: (request) => {
        if (request.action !== "delete") return;
        onDeleteSettled();
        if (!embedded && navigation.isFocused()) closeScreen(navigation);
      },
      onFailed: (request) => {
        if (request.action === "delete") onDeleteSettled();
      },
    },
  });
  const requestedClose = useRef(false);
  useEffect(() => {
    if (!scopeReady || !confirmClose || requestedClose.current || task.status === "closed") return;
    requestedClose.current = true;
    confirm(task, "close");
  }, [confirm, confirmClose, scopeReady, task]);
  const taskSessionsByTaskId = useMemo(
    () => buildTaskSessionsByTaskId(summaries.filter((session) => session.taskId === task.id)),
    [summaries, task.id],
  );
  const taskSessions = useMemo(
    () => taskSessionsByTaskId.get(task.id) ?? [],
    [taskSessionsByTaskId, task.id],
  );
  const activeContext = useMemo(
    () => deriveActiveTaskSessionContextByTaskId(taskSessionsByTaskId).get(task.id),
    [taskSessionsByTaskId, task.id],
  );
  const { isAvailable: canRemoveWorktree, openDialog: openRemoveWorktree } = removeWorktree;
  const actions = useMemo(
    () =>
      resolveTaskDetailsActions({
        task,
        taskSessions,
        historicalSessions: records,
        activeSessionRole: activeContext?.role,
        canRemoveWorktree,
      }),
    [activeContext?.role, canRemoveWorktree, records, task, taskSessions],
  );
  const runDetailsAction = useCallback(
    (action: TaskWorkflowAction) => {
      runAction(task, action, actions.sessionOptionsOf);
    },
    [actions.sessionOptionsOf, runAction, task],
  );
  const { move, progress } = useTransferProgress({
    kind: "task",
    workspaceId: workspace.workspaceId,
    taskId: task.id,
  });
  const menuItems = useMemo(
    () => [
      ...(move && task.runnerId && task.status !== "closed"
        ? [
            {
              id: "move",
              title: progress ? phaseLabel(progress) : transferLabel,
              icon: "arrow-right-left" as const,
            },
          ]
        : []),
      ...taskDetailsMenuItems({ actions, enabled: scopeReady, showUnlink, unlinking }),
    ],
    [move, progress, task.runnerId, task.status, actions, scopeReady, showUnlink, unlinking],
  );
  const selectMenu = useCallback(
    (id: string) => {
      if (id === "move")
        return move?.({ kind: "task", workspaceId: workspace.workspaceId, taskId: task.id });
      const choice = taskDetailsMenuChoice(id, actions);
      if (!choice) return;
      switch (choice.kind) {
        case "delete":
          confirm(task, "delete");
          return;
        case "unlink_pull_request":
          void unlinkPullRequest(task.id);
          return;
        case "action":
          runDetailsAction(choice.action.action);
          return;
        case "core":
          confirm(task, choice.action.confirmation);
          return;
        case "remove_worktree":
          openRemoveWorktree();
          return;
      }
    },
    [
      move,
      workspace.workspaceId,
      actions,
      confirm,
      openRemoveWorktree,
      runDetailsAction,
      task,
      unlinkPullRequest,
    ],
  );
  const menu = useMemo(
    () => <TaskActionsMenu taskTitle={task.title} items={menuItems} onSelect={selectMenu} />,
    [menuItems, selectMenu, task.title],
  );
  return {
    transferPhase: progress ? phaseLabel(progress) : null,
    primary: actions.primary,
    runAction: runDetailsAction,
    menu,
    worktreeReadError: removeWorktree.sheetReadError,
    confirmations: (
      <>
        {confirmations}
        <TaskRemoveWorktreeConfirm dialog={removeWorktree.dialog} />
      </>
    ),
  };
}

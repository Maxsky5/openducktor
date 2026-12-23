import { unfilteredRepoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useDialogPresence } from "@/components/ui/dialog";
import type { TaskCreateDestination } from "@openducktor/frontend-core/tasks/create/use-task-create-workspace";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { EditTaskSection } from "@openducktor/frontend-core/tasks/create/task-composer-types";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { CreateTaskOptions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";

export type TaskWorkflowTaskComposerModel = {
  /** True while the form shows: open, or closed until its exit ends. Mount the form only then. */
  present: boolean;
  open: boolean;
  task: TaskCard | null;
  tasks: TaskCard[];
  destination: TaskCreateDestination | null;
  initialTitle: string;
  initialWorkflowId: string | null;
  initialEditSection?: EditTaskSection;
  onOpenChange: (open: boolean) => void;
  /** Opens the shown form again, with the draft that a failed background save gives back. */
  onReopen: () => void;
};

type TaskComposerOpening =
  | {
      kind: "create";
      destination: TaskCreateDestination | null;
      initialTitle: string;
      initialWorkflowId: string | null;
    }
  | {
      kind: "edit";
      workspaceId: string;
      workspaceName: string;
      taskId: string;
      section: EditTaskSection;
    };

type TaskComposerState = { kind: "closed" } | TaskComposerOpening;

const CLOSED_TASK_COMPOSER: TaskComposerState = { kind: "closed" };

type TaskWorkflowComposer = {
  onCreateTask: (options?: CreateTaskOptions) => void;
  onEdit: (taskId: string, section?: EditTaskSection) => void;
  composer: TaskWorkflowTaskComposerModel;
};

/**
 * The New task and Edit task form of the task workflow actions.
 * - New task starts in the workspace that was active when it opened. The user can pick another
 *   open workspace in the form.
 * - Edit task keeps its workspace and last saved task while local drafts remain open.
 * - Each opening has its own close handler, so an earlier save cannot close a later form.
 * - A closed form keeps the content of its opening until its exit animation ends, so it does not
 *   show an empty form while it closes. Then `present` turns false, and the form unmounts.
 */
export function useTaskWorkflowComposer({
  activeWorkspace,
  tasks,
  selectWorkspace,
}: {
  activeWorkspace: ActiveWorkspace | null;
  tasks: TaskCard[];
  /** Selects a workspace, so Reopen can show an Edit task of a workspace that is not active. */
  selectWorkspace: (workspaceId: string) => Promise<void>;
}): TaskWorkflowComposer {
  // A state object is one opening of the form. A task refresh keeps it, so the close handler that
  // a save captured still closes the form.
  const [state, setState] = useState<TaskComposerState>(CLOSED_TASK_COMPOSER);
  const shown = useShownOpening(state);
  const [lastSavedEditTask, setLastSavedEditTask] = useState<{
    opening: TaskComposerState;
    task: TaskCard;
  } | null>(null);
  const workspaceId = activeWorkspace?.workspaceId ?? null;
  const workspaceName = activeWorkspace?.workspaceName ?? null;
  const editTaskId = shown.kind === "edit" ? shown.taskId : null;
  const editingActiveWorkspace = shown.kind !== "edit" || shown.workspaceId === workspaceId;
  const onOpenChange = useCallback(
    (open: boolean): void => {
      if (!open) setState((current) => (current === state ? CLOSED_TASK_COMPOSER : current));
    },
    [state],
  );
  const composerTasks = useComposerTasks(
    editingActiveWorkspace && activeWorkspace ? activeWorkspace : null,
    editTaskId,
    editingActiveWorkspace ? tasks : [],
  );
  const savedEditTask = composerTasks.find((task) => task.id === editTaskId) ?? null;
  useEffect(() => {
    if (!savedEditTask) return;
    setLastSavedEditTask((current) =>
      current?.opening === shown && current.task === savedEditTask
        ? current
        : { opening: shown, task: savedEditTask },
    );
  }, [savedEditTask, shown]);
  const editTask =
    savedEditTask ?? (lastSavedEditTask?.opening === shown ? lastSavedEditTask.task : null);

  // The failure message keeps the Reopen of its save, so Reopen reads the workspace that is active
  // when the user selects it.
  const activeWorkspaceId = useRef(workspaceId);
  useLayoutEffect(() => {
    activeWorkspaceId.current = workspaceId;
  }, [workspaceId]);
  const onReopen = useCallback((): void => {
    // A copy is a new opening, so the close handler of the failed form cannot close it.
    if (shown.kind === "create") setState({ ...shown });
    if (shown.kind !== "edit") return;
    // A task save runs from Details, so Edit task opens there to show the fields and the failure.
    setState({ ...shown, section: "details" });
    // Edit task shows only a task of the active workspace. Selection reports its failures.
    if (shown.workspaceId !== activeWorkspaceId.current)
      void selectWorkspace(shown.workspaceId).catch(() => {});
  }, [selectWorkspace, shown]);

  const onCreateTask = useCallback(
    (options?: CreateTaskOptions): void => {
      setState({
        kind: "create",
        destination: workspaceId && workspaceName ? { workspaceId, workspaceName } : null,
        initialTitle: options?.initialTitle ?? "",
        initialWorkflowId: options?.workflowId ?? null,
      });
    },
    [workspaceId, workspaceName],
  );
  const onEdit = useCallback(
    (taskId: string, section: EditTaskSection = "details"): void => {
      // Without an active workspace there is no task to edit.
      if (workspaceId !== null && workspaceName !== null)
        setState({
          kind: "edit",
          workspaceId,
          workspaceName,
          taskId,
          section,
        });
    },
    [workspaceId, workspaceName],
  );

  return {
    onCreateTask,
    onEdit,
    composer: taskComposerModel(
      shown,
      state.kind !== "closed",
      composerTasks,
      editTask,
      onOpenChange,
      onReopen,
    ),
  };
}

/** The opening that the form shows: the open one, or the closed one during its exit. */
function useShownOpening(state: TaskComposerState): TaskComposerState {
  const [lastOpening, setLastOpening] = useState<TaskComposerOpening | null>(null);
  if (state.kind !== "closed" && state !== lastOpening) setLastOpening(state);
  const mounted = useDialogPresence(state.kind !== "closed");
  return state.kind === "closed" && mounted && lastOpening ? lastOpening : state;
}

function taskComposerModel(
  state: TaskComposerState,
  isOpen: boolean,
  composerTasks: TaskCard[],
  editTask: TaskCard | null,
  onOpenChange: (open: boolean) => void,
  onReopen: () => void,
): TaskWorkflowTaskComposerModel {
  return {
    present: state.kind !== "closed",
    open: isOpen && (state.kind === "create" || editTask !== null),
    task: editTask,
    tasks: composerTasks,
    destination:
      state.kind === "closed"
        ? null
        : state.kind === "create"
          ? state.destination
          : {
              workspaceId: state.workspaceId,
              workspaceName: state.workspaceName,
            },
    initialTitle: state.kind === "create" ? state.initialTitle : "",
    initialWorkflowId: state.kind === "create" ? state.initialWorkflowId : null,
    initialEditSection: state.kind === "edit" ? state.section : "details",
    onOpenChange,
    onReopen,
  };
}

function useComposerTasks(
  workspace: ActiveWorkspace | null,
  taskId: string | null,
  tasks: TaskCard[],
): TaskCard[] {
  const workspaceId = workspace?.workspaceId ?? null;
  const boardTask = tasks.find((task) => task.id === taskId);
  const taskQuery = useQuery({
    ...unfilteredRepoTaskDataQueryOptions(workspace ?? { workspaceId: "" }),
    enabled: workspaceId !== null && taskId !== null && !boardTask,
  });
  const composerTasks = boardTask || !taskQuery.isSuccess ? tasks : taskQuery.data.tasks;
  const editTask = composerTasks.find((task) => task.id === taskId);
  useEffect(() => {
    if (!taskId || editTask || taskQuery.isPending || taskQuery.isFetching) return;
    toast.error(taskQuery.isError ? "Could not load the task" : "The task no longer exists", {
      id: `task-edit-unavailable:${workspaceId}:${taskId}`,
      description: taskQuery.isError
        ? "Reload and open the task again."
        : "The task was removed from this workspace.",
    });
  }, [editTask, taskId, workspaceId, taskQuery.isError, taskQuery.isFetching, taskQuery.isPending]);
  return composerTasks;
}

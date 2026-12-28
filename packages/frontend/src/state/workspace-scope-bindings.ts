import { type Context, createElement, type ReactNode, use, useMemo, useState } from "react";
import {
  ActiveWorkspaceContext,
  DocumentStateContext,
  TaskControlContext,
  TaskSnapshotContext,
  TasksStateContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  ChecksStateContext,
  WorkspaceBranchStateContext,
  WorkspaceStateContext,
} from "@/state/app-state-contexts";

export type ContextBinding = (children: ReactNode) => ReactNode;

export function useContextBinding<T>(context: Context<T>): ContextBinding {
  const value = use(context);
  return useMemo(
    () => (children) => createElement(context.Provider, { value }, children),
    [context, value],
  );
}

/**
 * Reads a context while `isActive` is true and keeps the last active value frozen when `isActive`
 * is false, without subscribing to updates while inactive.
 */
function useFrozenContextBinding<T>(context: Context<T>, isActive: boolean): ContextBinding {
  const live = isActive ? { value: use(context) } : null;
  const [state, setState] = useState<{ value: T; binding: ContextBinding }>(() => {
    if (!live) {
      throw new Error("A frozen workspace scope must mount while active.");
    }
    return {
      value: live.value,
      binding: (children) => createElement(context.Provider, { value: live.value }, children),
    };
  });
  if (live && !Object.is(state.value, live.value)) {
    const next = {
      value: live.value,
      binding: (children: ReactNode) =>
        createElement(context.Provider, { value: live.value }, children),
    };
    setState(next);
    return next.binding;
  }
  return state.binding;
}

/**
 * Captures the canonical set of workspace, task, branch, check, document, and workflow-action
 * contexts. When `isActive` is false, stops subscribing to those contexts and returns the last
 * active bindings so hidden kept views do not re-render on cross-workspace updates.
 */
export function useWorkspaceScopeBindings(isActive = true): readonly ContextBinding[] {
  const activeWorkspace = useFrozenContextBinding(ActiveWorkspaceContext, isActive);
  const workspaceState = useFrozenContextBinding(WorkspaceStateContext, isActive);
  const branchState = useFrozenContextBinding(WorkspaceBranchStateContext, isActive);
  const tasksState = useFrozenContextBinding(TasksStateContext, isActive);
  const taskSnapshot = useFrozenContextBinding(TaskSnapshotContext, isActive);
  const taskControl = useFrozenContextBinding(TaskControlContext, isActive);
  const taskWorkflowActions = useFrozenContextBinding(TaskWorkflowActionsContext, isActive);
  const checksState = useFrozenContextBinding(ChecksStateContext, isActive);
  const documentState = useFrozenContextBinding(DocumentStateContext, isActive);
  return useMemo(
    () => [
      activeWorkspace,
      workspaceState,
      branchState,
      tasksState,
      taskSnapshot,
      taskControl,
      taskWorkflowActions,
      checksState,
      documentState,
    ],
    [
      activeWorkspace,
      workspaceState,
      branchState,
      tasksState,
      taskSnapshot,
      taskControl,
      taskWorkflowActions,
      checksState,
      documentState,
    ],
  );
}

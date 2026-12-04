import type { ParamListBase, StackNavigationState } from "expo-router/react-navigation";
import { z } from "zod";
import { isPushedScreen } from "./pushed-screens";

export const TASK_DETAILS_SCREEN = "task/[workspaceId]/[taskId]";
const CHANGES_SCREEN = "work/changes";
const taskOwnerSchema = z.object({ workspaceId: z.string(), taskId: z.string() });

type TaskStack = StackNavigationState<ParamListBase>;

/** Leave only the current task's inactive Changes entry in the native stack. */
export function scopeTaskChangesPreload(state: TaskStack): TaskStack {
  const active = state.routes[state.index];
  const routes = state.routes.filter((route) => {
    if (route.name !== CHANGES_SCREEN || !route.isPreloaded) return true;
    if (active?.name !== TASK_DETAILS_SCREEN) return false;
    const owner = taskOwnerSchema.safeParse(active.params);
    const pending = taskOwnerSchema.safeParse(route.params);
    return (
      owner.success &&
      pending.success &&
      owner.data.workspaceId === pending.data.workspaceId &&
      owner.data.taskId === pending.data.taskId
    );
  });
  return routes.length === state.routes.length ? state : { ...state, routes };
}

/** Keep the screens behind Task Details and its pushed work views attached during Back. */
export function getAttachedTaskRouteKeys(
  routes: readonly { key?: string | undefined; name: string }[],
  activeIndex: number,
): ReadonlySet<string> {
  const attached = new Set<string>();
  let insideTask = false;
  for (const route of routes.slice(1, activeIndex + 1)) {
    if (!isPushedScreen(route.name)) insideTask = false;
    if (route.name === TASK_DETAILS_SCREEN) insideTask = true;
    if (insideTask && route.key) attached.add(route.key);
  }
  return attached;
}

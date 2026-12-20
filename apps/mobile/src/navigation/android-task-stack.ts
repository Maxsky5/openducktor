import type { ParamListBase, StackNavigationState } from "expo-router/react-navigation";
import { z } from "zod";
import { isPushedScreen } from "./pushed-screens";

export const TASK_DETAILS_SCREEN = "task/[workspaceId]/[taskId]";
const SESSION_SCREEN = "session";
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

const EMPTY_ATTACHED_ROUTE_KEYS: ReadonlySet<string> = new Set();
const SNAPSHOT_SEPARATOR = "\0";

/**
 * Keep the screens behind Task Details and pushed detail/work views above Session attached on
 * Android, so Back does not synchronously re-attach and re-draw a large transcript or task screen.
 */
export function getAttachedTaskRouteKeys(
  routes: readonly { key?: string | undefined; name: string }[],
  activeIndex: number,
): ReadonlySet<string> {
  let attached: Set<string> | null = null;
  let insideTask = false;
  let insideSession = false;
  for (let index = 1; index <= activeIndex && index < routes.length; index += 1) {
    const route = routes[index];
    if (!route) continue;
    if (!isPushedScreen(route.name)) {
      insideTask = false;
      insideSession = false;
      continue;
    }
    if (route.name === TASK_DETAILS_SCREEN) insideTask = true;
    if (insideTask) {
      if (route.key) {
        attached ??= new Set<string>();
        attached.add(route.key);
      }
      continue;
    }
    if (route.name === SESSION_SCREEN) {
      insideSession = true;
      continue;
    }
    if (insideSession && route.key) {
      attached ??= new Set<string>();
      attached.add(route.key);
    }
  }
  return attached ?? EMPTY_ATTACHED_ROUTE_KEYS;
}

/**
 * Encodes the attached Task Details stack state into a primitive string so `useNavigationState`
 * ignores navigations outside Task Details without re-rendering the root stack.
 */
export function attachedTaskStackSnapshot(
  routes: readonly { key?: string | undefined; name: string }[] | undefined,
  activeIndex: number,
): string {
  if (!routes || activeIndex < 1) return "";
  const attached = getAttachedTaskRouteKeys(routes, activeIndex);
  if (attached.size === 0) return "";
  const topKey = routes[activeIndex]?.key ?? "";
  const belowKey = routes[activeIndex - 1]?.key ?? "";
  const backPrefix =
    topKey && belowKey && attached.has(topKey)
      ? `${topKey}${SNAPSHOT_SEPARATOR}${belowKey}`
      : SNAPSHOT_SEPARATOR;
  return `${backPrefix}${SNAPSHOT_SEPARATOR}${Array.from(attached).join(SNAPSHOT_SEPARATOR)}`;
}

export type AttachedTaskStackState = {
  readonly attachedRoutes: ReadonlySet<string>;
  readonly topKey: string | null;
  readonly belowKey: string | null;
};

/** Parses a snapshot produced by `attachedTaskStackSnapshot`. */
export function parseAttachedTaskStackSnapshot(snapshot: string): AttachedTaskStackState {
  if (!snapshot) {
    return { attachedRoutes: EMPTY_ATTACHED_ROUTE_KEYS, topKey: null, belowKey: null };
  }
  const [topKey = "", belowKey = "", ...keys] = snapshot.split(SNAPSHOT_SEPARATOR);
  return {
    attachedRoutes: keys.length > 0 ? new Set(keys) : EMPTY_ATTACHED_ROUTE_KEYS,
    topKey: topKey || null,
    belowKey: belowKey || null,
  };
}

import type { ParamListBase, StackNavigationState } from "expo-router/react-navigation";
import { z } from "zod";
import { isPushedScreen } from "./pushed-screens";

export const TASK_DETAILS_SCREEN = "task/[workspaceId]/[taskId]";
export const SESSION_SCREEN = "session";
const CHANGES_SCREEN = "work/changes";
const taskOwnerSchema = z.object({ workspaceId: z.string(), taskId: z.string() });

type TaskStack = StackNavigationState<ParamListBase>;

/**
 * Leave only the inactive entries that the active screen can open: the Changes entry of the current
 * task, and a session over the tabs.
 */
export function scopePreloadedRoutes(state: TaskStack): TaskStack {
  const active = state.routes[state.index];
  const routes = state.routes.filter((route) => {
    if (!route.isPreloaded) return true;
    if (route.name === SESSION_SCREEN) return state.index === 0;
    if (route.name !== CHANGES_SCREEN) return true;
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

/** The actions that open a session on top of the stack. */
export const sessionOpenSchema = z.object({
  type: z.enum(["PUSH", "NAVIGATE"]),
  payload: z.object({
    name: z.literal(SESSION_SCREEN),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
});

type SessionOpenParams = z.infer<typeof sessionOpenSchema>["payload"]["params"];

/** Removes the preloaded session of a press that did not become a tap. */
export const dropSessionPreloadAction = { type: "DROP_SESSION_PRELOAD" } as const;

/**
 * The router reuses a preloaded route by its name alone. So the push of a session keeps the preload
 * only when it names the same session with the same params. Without params, no preload stays.
 */
export const dropSessionPreloadUnlessSameParams = (
  state: TaskStack,
  params: SessionOpenParams | null,
): TaskStack => {
  const wanted = params ? JSON.stringify(params) : null;
  const routes = state.routes.filter(
    (route) =>
      route.name !== SESSION_SCREEN ||
      !route.isPreloaded ||
      JSON.stringify(route.params) === wanted,
  );
  return routes.length === state.routes.length ? state : { ...state, routes };
};

const EMPTY_ATTACHED_ROUTE_KEYS: ReadonlySet<string> = new Set();
const SNAPSHOT_SEPARATOR = "\0";

/**
 * Keep the screens behind Session, Task Details, and pushed detail/work views attached on Android,
 * so Back does not synchronously re-attach and re-draw the tabs, a large transcript, or a task.
 */
export function getAttachedTaskRouteKeys(
  routes: readonly { key?: string | undefined; name: string }[],
  activeIndex: number,
): ReadonlySet<string> {
  let attached: Set<string> | null = null;
  let insideAttachedChain = false;
  for (let index = 1; index <= activeIndex && index < routes.length; index += 1) {
    const route = routes[index];
    if (!route) continue;
    if (!isPushedScreen(route.name)) {
      insideAttachedChain = false;
      continue;
    }
    const previous = routes[index - 1];
    if (
      route.name === TASK_DETAILS_SCREEN ||
      // A session over the tabs or a pushed screen, not over a sheet.
      (route.name === SESSION_SCREEN &&
        (index === 1 || (previous !== undefined && isPushedScreen(previous.name))))
    ) {
      insideAttachedChain = true;
    }
    if (insideAttachedChain && route.key) {
      attached ??= new Set<string>();
      attached.add(route.key);
    }
  }
  // A preloaded session gets the native props of its push now, so only its state changes later.
  const preloaded = routes[activeIndex + 1];
  if (activeIndex === 0 && preloaded?.name === SESSION_SCREEN && preloaded.key) {
    return new Set([preloaded.key]);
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
  if (!routes) return "";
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

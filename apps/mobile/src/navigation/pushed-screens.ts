/**
 * Sessions, the tool calls of a session, tasks, and work views are pushed screens of the app stack.
 * The other routes are sheets.
 */
export const isPushedScreen = (name: string): boolean =>
  name === "session" ||
  name === "new-chat" ||
  name === "tool-call" ||
  name === "html-preview" ||
  name.startsWith("task/") ||
  name.startsWith("work/");

/**
 * True when no pushed screen lies above the route in its stack. A sheet above the route leaves it in
 * view: the route stays on screen and current for its work. A preloaded route is out of view until
 * it becomes active. A route that the routes do not hold yet is a new push and is in view.
 */
export const isRouteInView = (
  routes: readonly { key: string; name: string; isPreloaded?: true }[],
  routeKey: string,
): boolean => {
  const index = routes.findIndex((route) => route.key === routeKey);
  if (index === -1) return true;
  if (routes[index]?.isPreloaded) return false;
  return !routes.some(
    (route, position) => position > index && !route.isPreloaded && isPushedScreen(route.name),
  );
};

/**
 * True when pushing `routeName` onto `state` will not duplicate the route already on top of the
 * stack. Keeps fast double taps from pushing two copies of a singleton screen.
 */
export const canPushSingletonRoute = (
  state:
    | {
        index?: number | undefined;
        routes: readonly { name: string }[];
      }
    | undefined,
  routeName: string,
): boolean => {
  const topRoute = state ? state.routes[state.index ?? state.routes.length - 1] : undefined;
  return topRoute?.name !== routeName;
};

export type AncestorNavigationNode = {
  getState: () =>
    | {
        type?: string | undefined;
        index?: number | undefined;
        routeNames?: readonly string[] | undefined;
        routes: readonly { name: string }[];
      }
    | undefined;
  getParent?: (() => AncestorNavigationNode | undefined) | undefined;
};

/**
 * Walks up from `navigation` to find the nearest stack navigator whose `routeNames` owns `name`.
 * Freshly seeded Expo Router states leave `type` undefined until the first action runs on that
 * navigator, so both `undefined` and `"stack"` qualify. It throws when no stack has the screen.
 */
export const findAncestorStack = <Node extends AncestorNavigationNode>(
  navigation: Node,
  name: string,
): Node => {
  let current: Node | undefined = navigation;
  while (current) {
    const state = current.getState();
    if (
      state !== undefined &&
      (state.type === undefined || state.type === "stack") &&
      state.routeNames?.includes(name)
    ) {
      return current;
    }
    // SAFETY: every parent in the navigator chain conforms to the same caller navigation type.
    current = current.getParent?.() as Node | undefined;
  }
  throw new Error(`No stack above this screen has the screen "${name}".`);
};

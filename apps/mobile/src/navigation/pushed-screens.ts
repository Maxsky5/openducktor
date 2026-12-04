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

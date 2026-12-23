import { StackActions } from "expo-router/react-navigation";
import { canPushSingletonRoute, findAncestorStack } from "./pushed-screens";
import type { RawRouteParams } from "./route-params";

type PushAction = ReturnType<typeof StackActions.push>;

type StackLikeNavigation = {
  getState: () =>
    | {
        type?: string | undefined;
        index?: number | undefined;
        routeNames?: readonly string[] | undefined;
        routes: readonly { name: string }[];
      }
    | undefined;
  getParent?: (() => StackLikeNavigation | undefined) | undefined;
  dispatchSync: (action: PushAction) => void;
};

/**
 * Pushes a singleton screen on the current stack in the event that asks for it. `router.push` goes
 * through the routing queue of Expo Router, which adds an extra render and href resolution pass
 * before the screen can mount. If the top route already has `name`, a fast second press does not
 * push a duplicate screen.
 */
export const pushSingletonScreen = (
  navigation: StackLikeNavigation,
  name: string,
  params?: RawRouteParams,
): boolean => {
  if (!canPushSingletonRoute(navigation.getState(), name)) return false;
  navigation.dispatchSync(StackActions.push(name, params));
  return true;
};

/**
 * `pushSingletonScreen` on the nearest stack above `navigation` that has the screen `name`, such as
 * the app stack from a screen inside the tabs. It throws when no stack has the screen.
 */
export const pushAncestorSingletonScreen = (
  navigation: StackLikeNavigation,
  name: string,
  params?: RawRouteParams,
): boolean => {
  return pushSingletonScreen(findAncestorStack(navigation, name), name, params);
};

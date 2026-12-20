import { StackActions } from "expo-router/react-navigation";
import { canPushSingletonRoute } from "./pushed-screens";
import type { RawRouteParams } from "./route-params";

type PushAction = ReturnType<typeof StackActions.push>;

type StackLikeNavigation = {
  getState: () =>
    | {
        index?: number | undefined;
        routes: readonly { name: string }[];
      }
    | undefined;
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

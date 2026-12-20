import {
  NavigationRouteContext,
  useIsFocused,
  useNavigationState,
  useRoute,
} from "expo-router/react-navigation";
import { createContext, use, useLayoutEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import type { ScreenStackProps } from "react-native-screens";
import { getSwipeRevealedRouteKey, subscribeSwipeRevealedRoute } from "./swipe-back-state";

type StackNativeProps = Partial<Omit<ScreenStackProps, "children">>;

const everyScreen = (): boolean => true;
const NO_SWIPE: StackNativeProps = {};
const SWIPE: StackNativeProps = { goBackGesture: "swipeRight" };

export type InlineSwipe = { offset: SharedValue<number>; close: () => void };
export const InlineSwipeContext = createContext<SharedValue<InlineSwipe | null> | null>(null);

/** A phone child shares its parent's route. Swiping it must leave the native screen in place. */
export function useInlineSwipeBack(close: (() => void) | null) {
  const swipe = use(InlineSwipeContext);
  const focused = useIsFocused();
  const offset = useSharedValue(0);
  useLayoutEffect(() => {
    if (!focused || !close) return;
    swipe?.set({ offset, close });
    return () => {
      swipe?.set(null);
      offset.set(0);
    };
  }, [close, focused, offset, swipe]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));
  return { offset, style };
}

export const AttachedBackContext = createContext<{
  topKey: string;
  belowKey: string;
  dismiss: (topKey: string) => boolean;
} | null>(null);

/**
 * True while this screen has navigation focus or is being revealed beneath an interactive Android
 * swipe-back. Keeps continuous indicators (such as `BorderRay` and spinners) alive during the
 * swipe instead of freezing until the route pop finishes.
 */
export const useIsScreenActive = (): boolean => {
  const focused = useIsFocused();
  const routeKey = use(NavigationRouteContext)?.key ?? null;
  const revealed = useSyncExternalStore(
    subscribeSwipeRevealedRoute,
    () => routeKey !== null && getSwipeRevealedRouteKey() === routeKey,
    () => false,
  );
  return focused || revealed;
};

/**
 * The swipe back of a stack on Android, for its `unstable_nativeProps`. iOS has its own
 * interactive back swipe. The Android native stack has none, so `SwipeBackProvider` moves the
 * screens while a finger moves to the end side. The swipe is on while the top screen is a
 * pushed screen: `pushed` tells which routes are, because a sheet closes with a swipe down.
 */
export const useSwipeBackNativeProps = (
  pushed: (routeName: string) => boolean = everyScreen,
): StackNativeProps => {
  const route = useRoute();
  const swipes = useNavigationState((state) => {
    if (Platform.OS !== "android") return false;
    const stack = state.routes.find((entry) => entry.key === route.key)?.state;
    if (!stack?.routes || stack.index === undefined || stack.index < 1) return false;
    const topRoute = stack.routes[stack.index];
    return topRoute !== undefined && pushed(topRoute.name);
  });
  return swipes ? SWIPE : NO_SWIPE;
};

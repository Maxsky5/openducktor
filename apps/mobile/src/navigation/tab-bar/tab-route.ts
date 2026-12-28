import type { BottomTabBarProps } from "expo-router/js-tabs";
import { useCallback, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

/** VoiceOver reads the position of a tab, such as "1 of 4", only inside a tab bar. */
export const TAB_ROW_ROLE = Platform.OS === "ios" ? "tabbar" : "tablist";

type TabNavigation = Pick<BottomTabBarProps, "state" | "emitter" | "navigateToTab">;

/**
 * The press handler of the tabs: it closes the open create menu, then presses the tab as the
 * default tab bar does. A press reads the latest state, so each tab keeps one handler and a tab
 * change renders only the two tabs whose focus changed.
 */
export const useTabPress = (
  { state, emitter, navigateToTab }: TabNavigation,
  { open, close }: { open: boolean; close: () => void },
): ((routeKey: string) => void) => {
  const latest = useRef({ open, close, state, emitter, navigateToTab });
  useLayoutEffect(() => {
    latest.current = { open, close, state, emitter, navigateToTab };
  });
  return useCallback((routeKey: string): void => {
    const { open, close, state, emitter, navigateToTab } = latest.current;
    if (open) close();
    const focused = state.routes[state.index]?.key === routeKey;
    const event = emitter.emit({ type: "tabPress", target: routeKey, canPreventDefault: true });
    if (!focused && !event.defaultPrevented) navigateToTab(routeKey);
  }, []);
};

import type { NativeStackNavigationOptions } from "expo-router";
import { Platform } from "react-native";
import { useMemo } from "react";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";

/** The root stack owns the iOS status bar even while a form sheet covers the current screen. */
export const iosStatusBar = (
  scheme: "light" | "dark",
): Pick<NativeStackNavigationOptions, "statusBarStyle"> =>
  Platform.OS === "ios" ? { statusBarStyle: scheme === "dark" ? "light" : "dark" } : {};

/**
 * Native stack colors from the theme, so headers follow light and dark mode. Plain screens use
 * the content background; grouped screens use the grouped background, so the header and the
 * content read as one surface.
 */
export const useNativeStackTheme = (
  background: "plain" | "grouped" = "plain",
): NativeStackNavigationOptions => {
  const theme = useAppTheme();
  return useMemo(() => {
    const color =
      background === "grouped" ? theme.colors.groupedBackground : theme.colors.background;
    return {
      // Composite screens own fixed controls above their scroll views. Keep those below the bar.
      headerTransparent: false,
      headerStyle: { backgroundColor: color },
      headerTintColor: theme.colors.label,
      headerTitleStyle: { ...sansWeight("semibold"), fontSize: 17, color: theme.colors.label },
      headerLargeStyle: { backgroundColor: color },
      headerLargeTitleStyle: { ...sansWeight("bold"), fontSize: 30, color: theme.colors.label },
      headerShadowVisible: false,
      headerLargeTitleShadowVisible: false,
      contentStyle: { backgroundColor: color },
      headerBackButtonDisplayMode: "minimal",
      // The Android default push takes 450 ms with a long slow end. This one moves the pushed
      // screen cleanly over the stack, matching the swipe back direction. iOS keeps its own push.
      animation: Platform.OS === "android" ? "ios_from_right" : "default",
    };
  }, [background, theme]);
};

/**
 * A root screen of a tab: a large title on iOS that collapses on scroll. The demo keeps an opaque
 * header, so its Demo mode label shows below the header and not under it.
 */
export const rootScreenOptions = (demo: boolean): NativeStackNavigationOptions => ({
  headerLargeTitleEnabled: Platform.OS === "ios" && !demo,
  headerTransparent: Platform.OS === "ios" && !demo,
});

/**
 * A stable iOS header search button keeps enlarged text clear of fixed workspace controls.
 * Toolbar integration stays off so the custom bottom navigation cannot cover search.
 */
export const useHeaderSearchOptions = () => {
  const theme = useAppTheme();
  const { label, tertiaryLabel, tint, surface } = theme.colors;
  return useMemo<NonNullable<NativeStackNavigationOptions["headerSearchBarOptions"]>>(
    () => ({
      placement: Platform.OS === "ios" ? "integratedButton" : "stacked",
      allowToolbarIntegration: false,
      headerIconColor: label,
      textColor: label,
      hintTextColor: tertiaryLabel,
      tintColor: tint,
      barTintColor: surface,
    }),
    [label, surface, tertiaryLabel, tint],
  );
};

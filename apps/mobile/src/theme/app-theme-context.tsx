import { DarkTheme, DefaultTheme, ThemeProvider } from "expo-router";
import { createContext, type PropsWithChildren, type ReactElement, use, useMemo } from "react";
// The one place that follows the theme with `useUnistyles`.
// oxlint-disable-next-line no-restricted-imports
import { UnistylesRuntime, useUnistyles } from "react-native-unistyles";
import type { AppTheme } from "./tokens";

const AppThemeContext = createContext<AppTheme | null>(null);

/**
 * Gives the current theme to the views that need theme values outside styles, such as the
 * underlay color of a control or the color of a spinner. Only this provider follows the theme
 * with `useUnistyles`, so a list row reads the theme from context and adds no Unistyles listener.
 * It follows the resolved theme, so system theme changes also update React consumers and native
 * navigation controls. It reads the theme by name: Midnight has the dark scheme, but its own colors.
 */
export function AppThemeProvider({ children }: PropsWithChildren): ReactElement {
  const { name, scheme } = useUnistyles().theme;
  const theme = useMemo(() => UnistylesRuntime.getTheme(name), [name]);
  return (
    <AppThemeContext value={theme}>
      <ThemeProvider value={scheme === "dark" ? DarkTheme : DefaultTheme}>{children}</ThemeProvider>
    </AppThemeContext>
  );
}

/** The current theme, for values outside styles. Styles read the theme in `StyleSheet.create`. */
export const useAppTheme = (): AppTheme => {
  const theme = use(AppThemeContext);
  if (!theme) throw new Error("useAppTheme needs an AppThemeProvider above it.");
  return theme;
};

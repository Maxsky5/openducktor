import type { ReactElement } from "react";
import { Platform, View, type ViewStyle } from "react-native";
import Animated, { type CSSStyle, cubicBezier } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { themeStyleCache } from "@/theme/theme-style-cache";
import type { AppTheme } from "@/theme/tokens";
import { useEndlessAnimation } from "./use-endless-animation";

type DesktopColorName = keyof AppTheme["desktop"];

/** The glow and the ring of a running dot. Only the opaque running colors get them. */
const pulseStyles = themeStyleCache((theme, color: DesktopColorName) => ({
  dot: { backgroundColor: theme.desktop[color] },
  glow: { backgroundColor: withAlpha(theme.desktop[color], 0.28) },
  ring: { borderColor: withAlpha(theme.desktop[color], 0.48) },
}));

export function StatusDot({
  color,
  running = false,
}: {
  color: DesktopColorName;
  running?: boolean;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.frame}>
      {running &&
        (Platform.OS === "android" ? (
          <View style={[styles.dotGlow, pulseStyles(theme, color).glow]} />
        ) : (
          <RunningPulse color={color} />
        ))}
      <View style={[styles.dot, pulseStyles(theme, color).dot]} />
    </View>
  );
}

/** The desktop `running-status-dot`: a glow and a ring that pulse around the dot. */
function RunningPulse({ color }: { color: DesktopColorName }): ReactElement {
  const theme = useAppTheme();
  const glow = useEndlessAnimation(RUNNING_GLOW);
  const ring = useEndlessAnimation(RUNNING_RING);
  const pulses = pulseStyles(theme, color);
  return (
    <>
      <Animated.View style={[styles.dotGlow, pulses.glow, glow]} />
      {/* The ring exists only to animate, so reduced motion removes it. */}
      {ring ? <Animated.View style={[styles.dotRing, pulses.ring, ring]} /> : null}
    </>
  );
}

/** The desktop `odt-task-tab-status-glow` keyframes. */
const RUNNING_GLOW: CSSStyle<ViewStyle> = {
  animationName: {
    "0%": { opacity: 0.08, transform: [{ scale: 0.94 }] },
    "45%": { opacity: 0.58, transform: [{ scale: 1.12 }] },
    "72%": { opacity: 0.18, transform: [{ scale: 1.18 }] },
    "100%": { opacity: 0.08, transform: [{ scale: 0.94 }] },
  },
  animationDuration: 1350,
  animationIterationCount: "infinite",
  animationTimingFunction: "ease-in-out",
};

/** The desktop `odt-task-tab-status-ring` keyframes. */
const RUNNING_RING: CSSStyle<ViewStyle> = {
  animationName: {
    "0%": { opacity: 0.56, transform: [{ scale: 0.92 }] },
    "72%": { opacity: 0, transform: [{ scale: 1.28 }] },
    "100%": { opacity: 0, transform: [{ scale: 1.28 }] },
  },
  animationDuration: 1350,
  animationIterationCount: "infinite",
  animationTimingFunction: cubicBezier(0.16, 1, 0.3, 1),
};

const styles = StyleSheet.create({
  frame: { alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 5 },
  dotGlow: { position: "absolute", width: 15, height: 15, borderRadius: 8 },
  dotRing: { position: "absolute", width: 13, height: 13, borderRadius: 7, borderWidth: 1 },
});

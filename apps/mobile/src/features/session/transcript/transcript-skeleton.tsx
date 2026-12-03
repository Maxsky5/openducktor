import type { ReactElement } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { DELAYED_FADE_IN, FADE_OUT, SKELETON_PULSE } from "@/theme/tokens";
import { useEndlessAnimation } from "@/ui/use-endless-animation";

/**
 * The placeholder turns, from the oldest to the latest, as the desktop skeleton: a user message,
 * tool rows, and lines of an answer. The older turns fade, as the desktop turns fade toward the top.
 */
const TURNS = [
  { bubble: "44%", tools: ["36%"], answer: ["92%", "68%"], opacity: 0.35 },
  { bubble: "58%", tools: ["46%", "30%"], answer: ["94%", "86%", "62%"], opacity: 0.75 },
  { bubble: "40%", tools: ["38%"], answer: ["90%", "74%"], opacity: 1 },
] as const;

/**
 * Placeholder messages with the layout of a transcript, for the first load of a session, as the
 * desktop skeleton. They appear late (`DELAYED_FADE_IN`), so a fast load shows none. They sit
 * above the composer, where the latest messages appear, and fade toward the top. They show no
 * text; assistive technology reads the label, such as "Loading session". A skeleton that `exits`
 * lies behind the rows that come in and fades out, so the swap shows no empty frame. In a short
 * space, such as a landscape phone, the placeholders clip at their top. `bottomInset` keeps the
 * placeholders clear of the system bars on a screen without a composer.
 */
export function TranscriptSkeleton({
  label,
  exits = false,
  bottomInset = 0,
}: {
  label: string;
  exits?: boolean;
  bottomInset?: number;
}): ReactElement {
  const theme = useAppTheme();
  const pulse = useEndlessAnimation(SKELETON_PULSE);
  return (
    <Animated.View
      style={[
        styles.root,
        bottomInset > 0 ? { paddingBottom: theme.space.lg + bottomInset } : null,
        exits ? [StyleSheet.absoluteFill, FADE_OUT] : DELAYED_FADE_IN,
      ]}
      {...(exits
        ? {
            pointerEvents: "none" as const,
            importantForAccessibility: "no-hide-descendants" as const,
            accessibilityElementsHidden: true,
          }
        : {
            accessible: true,
            accessibilityRole: "progressbar" as const,
            accessibilityLabel: label,
          })}
    >
      <Animated.View style={[styles.turns, pulse]}>
        {TURNS.map((turn) => (
          <View key={turn.bubble} style={[styles.turn, { opacity: turn.opacity }]}>
            <View style={[styles.bubble, { width: turn.bubble }]} />
            {turn.tools.map((width) => (
              <View key={width} style={styles.toolRow}>
                <View style={styles.toolIcon} />
                <View style={[styles.line, styles.toolLine, { width }]} />
              </View>
            ))}
            <View style={styles.answer}>
              {turn.answer.map((width) => (
                <View key={width} style={[styles.line, { width }]} />
              ))}
            </View>
          </View>
        ))}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * The skeleton of a step of the session screen that waits, such as its workspace or its owner. The
 * screen has no composer then, so the placeholders stay clear of the system bars.
 */
export function PendingTranscriptSkeleton({ label }: { label: string }): ReactElement {
  const { bottom } = useSafeAreaInsets();
  return <TranscriptSkeleton label={label} bottomInset={bottom} />;
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    width: "100%",
    maxWidth: theme.layout.readableWidth + 2 * theme.layout.screenPadding,
    alignSelf: "center",
    justifyContent: "flex-end",
    overflow: "hidden",
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.lg,
    paddingBottom: theme.space.lg,
  },
  // The turns shrink in a short space and clip at their top, so the latest placeholders stay
  // above the composer.
  turns: {
    flexShrink: 1,
    overflow: "hidden",
    justifyContent: "flex-end",
    gap: theme.space.xxl,
  },
  turn: { gap: theme.space.md },
  // The desktop user bubble shape, `rounded-xl rounded-br-sm`, in the placeholder color.
  bubble: {
    alignSelf: "flex-end",
    height: 40,
    borderRadius: theme.radius.xl,
    borderBottomRightRadius: theme.radius.sm,
    borderCurve: "continuous",
    backgroundColor: theme.desktop.secondary,
  },
  toolRow: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  toolIcon: { width: 14, height: 14, borderRadius: 4, backgroundColor: theme.desktop.secondary },
  toolLine: { height: 10 },
  answer: { gap: 10 },
  // The desktop `Skeleton` is `rounded-md bg-accent`. On the chat background, which is the
  // accent color in light mode, the placeholders use the secondary color so they show.
  line: { height: 12, borderRadius: theme.radius.md, backgroundColor: theme.desktop.secondary },
}));

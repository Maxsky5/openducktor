import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { citationAccent } from "@/theme/citation-colors";
import { withAlpha } from "@/theme/color-alpha";
import { sansWeight, touchSlop } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

/** What a feedback item points at: a passage of a chat or an artifact, or diff lines. */
export type FeedbackKind = "passage" | "diff";

const KIND_NAMES = {
  passage: "Comment",
  diff: "Diff comment",
} satisfies Record<FeedbackKind, string>;

/**
 * One feedback item as a compact chip, as the desktop composer shows it: a dot for its kind, its
 * target, and the start of its text. A tap opens its details. `onRemove` adds a cross.
 */
export function FeedbackChip({
  kind,
  target,
  text,
  onPress,
  onRemove = null,
}: {
  kind: FeedbackKind;
  target: string;
  /** The comment, or the quote of an item without a comment. */
  text: string;
  onPress: () => void;
  onRemove?: (() => void) | null;
}): ReactElement {
  const theme = useAppTheme();
  const label = `${KIND_NAMES[kind]} on ${target}`;
  const diffColor = theme.scheme === "dark" ? theme.palette.amber400 : theme.palette.amber700;
  const iconColor = kind === "passage" ? citationAccent(theme) : diffColor;
  return (
    <View style={styles.chip}>
      <Touchable
        feedback="opacity"
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        accessibilityHint="Shows the comment."
        style={styles.body}
      >
        <Icon
          name={kind === "passage" ? "message-square" : "file-diff"}
          size={13}
          colorValue={iconColor}
        />
        <Text numberOfLines={1} style={styles.target}>
          {target}
        </Text>
        <Text numberOfLines={1} style={styles.text}>
          {text}
        </Text>
      </Touchable>
      {onRemove ? (
        <Touchable
          feedback="opacity"
          onPress={onRemove}
          accessibilityRole="button"
          accessibilityLabel={`Remove the ${label.toLowerCase()}`}
          hitSlop={touchSlop(40)}
          style={styles.remove}
        >
          <Icon name="x" size={13} colorValue={theme.desktop.mutedForeground} />
        </Touchable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The desktop chip: `h-7 rounded-lg border bg-card text-xs`, a faint tint on dark surfaces.
  chip: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: 240,
    height: 30,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.desktop.border,
    backgroundColor:
      theme.scheme === "dark" ? withAlpha(theme.desktop.foreground, 0.04) : theme.desktop.card,
  },
  body: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: "100%",
    paddingLeft: 9,
    paddingRight: 4,
  },
  target: {
    ...sansWeight("medium"),
    flexShrink: 0,
    maxWidth: 140,
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
  text: {
    ...sansWeight("regular"),
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.foreground,
  },
  remove: { width: 24, height: 28, alignItems: "center", justifyContent: "center" },
}));

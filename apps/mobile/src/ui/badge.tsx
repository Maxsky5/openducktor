import { memo, type ReactElement } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { themeStyleCache } from "@/theme/theme-style-cache";
import type { Tone } from "@/theme/tokens";
import { Icon, type IconName } from "./icon";
import { Text } from "./text";
import { useFontScale } from "./window-metrics";

export type BadgeProps = {
  label: string;
  tone?: Tone | undefined;
  icon?: IconName | undefined;
  /** A colored dot before the label, as the desktop priority badge. */
  dot?: boolean | undefined;
  /** A screen reader name when the visible label is short, such as "P1". */
  accessibilityLabel?: string | undefined;
  /** Extra layout, such as a shrink in a wrapping row. */
  style?: StyleProp<ViewStyle> | undefined;
};

/** The plain styles of a tone. Lists render many badges, so a badge calls no style function. */
const toneStyles = themeStyleCache((theme, tone: Tone) => {
  const colors = theme.tones[tone];
  const badge = theme.badges[tone];
  return {
    box: { backgroundColor: badge.surface, borderColor: badge.border },
    text: { color: badge.text },
    dot: { backgroundColor: colors.accent },
    halo: { boxShadow: `0 0 0 3px ${colors.surface}` },
  };
});

/**
 * The desktop badge: a capsule with a colored wash, an outline, and colored text. The text
 * carries the meaning, so color is never the only signal.
 */
export const Badge = memo(function Badge({
  label,
  tone = "neutral",
  icon,
  dot = false,
  accessibilityLabel,
  style,
}: BadgeProps): ReactElement {
  const toned = toneStyles(useAppTheme(), tone);
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel ?? label}
      style={[styles.badge, toned.box, style]}
    >
      {icon ? <Icon name={icon} size={12} colorStyle={toned.text} /> : null}
      {dot ? <View style={[styles.dot, toned.dot]} /> : null}
      <Text variant="caption2" numberOfLines={1} style={[styles.label, toned.text]}>
        {label}
      </Text>
    </View>
  );
});

/** A badge for a first load: the capsule of a badge, as tall as a badge with a label. */
export function BadgePlaceholder({ width }: { width: number }): ReactElement {
  const fontScale = useFontScale();
  return <View style={[styles.badge, styles.placeholder(width, fontScale)]} />;
}

/** A status as a colored dot and a word, as the desktop sidebar rows ("running"). */
export const StatusLabel = memo(function StatusLabel({
  label,
  tone,
  pulse = false,
}: {
  label: string;
  tone: Tone;
  /** True for a live state, such as Running. */
  pulse?: boolean;
}): ReactElement {
  const toned = toneStyles(useAppTheme(), tone);
  return (
    <View style={styles.status} accessible accessibilityLabel={label}>
      {/* A static halo marks live rows without drawing animation frames. */}
      <View style={[styles.statusDot, toned.dot, pulse ? toned.halo : null]} />
      <Text variant="footnote" weight="medium" numberOfLines={1} style={toned.text}>
        {label}
      </Text>
    </View>
  );
});

/** The parent names the state. A static halo marks live rows without drawing animation frames. */
export const StatusDot = memo(function StatusDot({
  tone,
  size = 8,
  pulse = false,
}: {
  tone: Tone;
  size?: number;
  pulse?: boolean;
}): ReactElement {
  const toned = toneStyles(useAppTheme(), tone);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width: size, height: size, borderRadius: size / 2 },
        toned.dot,
        pulse ? toned.halo : null,
      ]}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    minHeight: 22,
    paddingHorizontal: 8,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
  },
  // The outlined `caption2` label line, and never less than the minimum height of a badge.
  placeholder: (width: number, fontScale: number) => ({
    width,
    height: Math.max(22, theme.type.caption2.lineHeight * fontScale + 2),
    backgroundColor: theme.colors.fill,
    borderColor: theme.colors.fill,
  }),
  dot: { width: 6, height: 6, borderRadius: 3 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  label: { flexShrink: 1 },
  status: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
}));

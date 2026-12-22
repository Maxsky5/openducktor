import { memo, type ReactElement } from "react";
import { type StyleProp, Text, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { themeStyleCache } from "@/theme/theme-style-cache";
import type { ThemeColorName } from "@/theme/tokens";
import { ICONS, type IconName } from "./icon-names";
import { LUCIDE_GLYPHS } from "./lucide-glyphs";

export type { IconName } from "./icon-names";

export type IconProps = {
  name: IconName;
  size?: number | undefined;
  /** A theme color name. */
  color?: ThemeColorName | undefined;
  /** An explicit color, such as a status accent. */
  colorValue?: string | undefined;
  /**
   * A theme style with the color, such as a tone style of the parent. A theme change then updates
   * the icon without a render.
   */
  colorStyle?: StyleProp<TextStyle>;
};

const tintStyles = themeStyleCache((theme, color: ThemeColorName): TextStyle => ({
  color: theme.colors[color],
}));

function TintedGlyph({
  name,
  size,
  color,
}: {
  name: IconName;
  size: number;
  color: ThemeColorName;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <Text
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      allowFontScaling={false}
      style={[styles.glyph, boxOf(size), tintStyles(theme, color)]}
    >
      {LUCIDE_GLYPHS[ICONS[name]]}
    </Text>
  );
}

/**
 * A decorative Lucide icon, as on desktop. It is a glyph of the embedded Lucide font, so it costs
 * one text view and shows in the first frame. The control around it carries the accessible name.
 */
export const Icon = memo(function Icon({
  name,
  size = 20,
  color = "label",
  colorValue,
  colorStyle,
}: IconProps): ReactElement {
  if (colorStyle === undefined && colorValue === undefined && color !== "label") {
    return <TintedGlyph name={name} size={size} color={color} />;
  }
  let tint: StyleProp<TextStyle> = styles.label;
  if (colorStyle !== undefined) tint = colorStyle;
  else if (colorValue !== undefined) tint = { color: colorValue };
  return (
    <Text
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      allowFontScaling={false}
      style={[styles.glyph, boxOf(size), tint]}
    >
      {LUCIDE_GLYPHS[ICONS[name]]}
    </Text>
  );
});

const boxes = new Map<number, TextStyle>();
/** One box style for each icon size, so an icon in a list row adds no style object per render. */
const boxOf = (size: number): TextStyle => {
  let box = boxes.get(size);
  if (!box) {
    box = { fontSize: size, lineHeight: size, width: size, height: size };
    boxes.set(size, box);
  }
  return box;
};

const styles = StyleSheet.create((theme) => ({
  glyph: {
    fontFamily: theme.fonts.icons,
    textAlign: "center",
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  label: { color: theme.colors.label },
}));

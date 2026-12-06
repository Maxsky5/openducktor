const HEX_WITH_ALPHA = /^(#[0-9a-f]{6})([0-9a-f]{2})?$/i;

/**
 * A color at a desktop opacity modifier, such as `border-border/50` or `bg-info-surface/40`: the
 * alpha of the color times `opacity`, from 0 to 1. A `#rrggbbaa` token keeps its share of its own
 * alpha, as the desktop CSS does, so a theme can give any token an alpha channel. Any other color
 * throws, because a string suffix on it would make a color that React Native drops with only a log
 * line.
 */
export const withAlpha = (color: string, opacity: number): string => {
  const match = HEX_WITH_ALPHA.exec(color);
  if (!match?.[1]) {
    throw new Error(`withAlpha needs a #rrggbb or #rrggbbaa color, not ${color}.`);
  }
  if (opacity < 0 || opacity > 1) {
    throw new Error(`withAlpha needs an opacity from 0 to 1, not ${opacity}.`);
  }
  const alpha = match[2] === undefined ? 1 : Number.parseInt(match[2], 16) / 255;
  const channel = Math.round(alpha * opacity * 255)
    .toString(16)
    .padStart(2, "0");
  return `${match[1]}${channel}`;
};

/**
 * Converts a `#rrggbb` or `#rrggbbaa` color into a signed 32-bit ARGB integer for native views
 * (`@ColorInt` on Android, `Int32` bit pattern on iOS).
 */
export const hexColorToArgbInt = (color: string): number => {
  const match = HEX_WITH_ALPHA.exec(color);
  if (!match?.[1]) {
    throw new Error(`hexColorToArgbInt needs a #rrggbb or #rrggbbaa color, not ${color}.`);
  }
  const rgb = Number.parseInt(match[1].slice(1), 16);
  const alpha = match[2] === undefined ? 0xff : Number.parseInt(match[2], 16);
  return (alpha << 24) | rgb;
};

/**
 * The opaque color of `top` at `opacity` over the opaque color `base`, as the desktop paints a
 * tint such as `bg-foreground/[0.035]` over a surface. The alpha of a `#rrggbbaa` top color adds
 * to `opacity`. A gradient that fades into a tinted surface needs this color.
 */
export const mixColors = (base: string, top: string, opacity: number): string => {
  const channels = (color: string) => {
    const match = HEX_WITH_ALPHA.exec(color);
    if (!match?.[1]) throw new Error(`mixColors needs a #rrggbb or #rrggbbaa color, not ${color}.`);
    const hex = match[1];
    return {
      rgb: [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)),
      alpha: match[2] === undefined ? 1 : Number.parseInt(match[2], 16) / 255,
    };
  };
  const under = channels(base);
  if (under.alpha !== 1) throw new Error(`mixColors needs an opaque base color, not ${base}.`);
  const over = channels(top);
  const amount = opacity * over.alpha;
  return `#${under.rgb
    .map((channel, index) =>
      Math.round(channel + ((over.rgb[index] ?? channel) - channel) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
};

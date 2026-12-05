import { requireNativeView } from "expo";
import { useFocusEffect } from "expo-router";
import { memo, type ReactElement, useCallback, useMemo, useState } from "react";
import { type ViewProps } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

/** The desktop `BorderRay` defaults: `strokeWidth={2.6}` and `rayLengthRatio={0.12}`, one turn in 3 s. */
const STROKE_WIDTH = 2.6;
const TURN_MS = 3000;

type NativeBorderRayProps = ViewProps & {
  colorArgb: number;
  cornerRadius: number;
  strokeWidth: number;
  outset: number;
  turnMs: number;
  running: boolean;
};

const NativeBorderRay = requireNativeView<NativeBorderRayProps>("OpenDucktorBorderRay");

const HEX_COLOR = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

const toArgbInt = (color: string): number => {
  const match = HEX_COLOR.exec(color);
  if (!match?.[1]) {
    throw new Error(`BorderRay needs a #rrggbb or #rrggbbaa color, not ${color}.`);
  }
  const rgb = Number.parseInt(match[1], 16);
  const alpha = match[2] === undefined ? 0xff : Number.parseInt(match[2], 16);
  return (alpha << 24) | rgb;
};

/**
 * The desktop `BorderRay`: a light that runs around a card while an agent works, such as the
 * composer card or a board card with a running session. Rendered on one native view (`PathMeasure`
 * on Android, `CAShapeLayer` on iOS) with zero Reanimated worklets or child segment views. It runs
 * only while its screen has focus and stays still when the system requests reduced motion.
 */
export const BorderRay = memo(function BorderRay({
  color,
  radius,
  turnMs = TURN_MS,
  strokeWidth = STROKE_WIDTH,
}: {
  color: string;
  radius: number;
  turnMs?: number | undefined;
  strokeWidth?: number | undefined;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const outset = Math.ceil(strokeWidth / 2 + 1);
  const frameStyle = useMemo(
    () => ({
      position: "absolute" as const,
      top: -outset,
      right: -outset,
      bottom: -outset,
      left: -outset,
    }),
    [outset],
  );
  return (
    <NativeBorderRay
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      colorArgb={toArgbInt(color)}
      cornerRadius={radius}
      strokeWidth={strokeWidth}
      outset={outset}
      turnMs={turnMs}
      running={focused && !reducedMotion}
      style={frameStyle}
    />
  );
});

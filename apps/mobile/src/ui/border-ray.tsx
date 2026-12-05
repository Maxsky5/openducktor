import { requireNativeView } from "expo";
import { useFocusEffect } from "expo-router";
import { memo, type ReactElement, useCallback, useMemo, useState } from "react";
import { type ViewProps } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { hexColorToArgbInt } from "@/theme/color-alpha";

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
      colorArgb={hexColorToArgbInt(color)}
      cornerRadius={radius}
      strokeWidth={strokeWidth}
      outset={outset}
      turnMs={turnMs}
      running={focused && !reducedMotion}
      style={frameStyle}
    />
  );
});

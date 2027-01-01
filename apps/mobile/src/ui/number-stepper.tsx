import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { haptics } from "./haptics";
import { IconButton } from "./icon-button";
import { Text } from "./text";

/**
 * A whole number from `min` to `max` between two step buttons, as the desktop `NumberInput`. Each
 * step ticks a selection haptic. Assistive technology reads one adjustable control.
 */
export function NumberStepper({
  label,
  value,
  min,
  max,
  disabled = false,
  onValueChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean | undefined;
  onValueChange: (value: number) => void;
}): ReactElement {
  const step = (by: 1 | -1): void => {
    const next = value + by;
    if (next < min || next > max) return;
    haptics.selection();
    onValueChange(next);
  };
  return (
    <View
      style={styles.stepper}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: value }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={
        disabled
          ? undefined
          : ({ nativeEvent }) => step(nativeEvent.actionName === "increment" ? 1 : -1)
      }
    >
      <IconButton
        icon="minus"
        variant="outline"
        accessibilityLabel={`Decrease ${label}`}
        disabled={disabled || value <= min}
        onPress={() => step(-1)}
      />
      <Text weight="medium" tone={disabled ? "quaternary" : "label"} style={styles.value}>
        {value}
      </Text>
      <IconButton
        icon="plus"
        variant="outline"
        accessibilityLabel={`Increase ${label}`}
        disabled={disabled || value >= max}
        onPress={() => step(1)}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stepper: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  // The width fits two digits, so the buttons do not move.
  value: { minWidth: 28, textAlign: "center", fontVariant: ["tabular-nums"] },
}));

import type { PropsWithChildren } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";

export function OverrideEditor({
  children,
  disabled,
  saving = false,
  saveLabel,
  onSave,
  onCancel,
  onClear,
  clearLabel = "Reset",
}: PropsWithChildren<{
  disabled: boolean;
  saving?: boolean;
  saveLabel: string;
  /** Undefined while the value is not valid. */
  onSave: (() => void) | undefined;
  onCancel: () => void;
  onClear: (() => void) | undefined;
  clearLabel?: string;
}>) {
  return (
    <View style={styles.editor}>
      {children}
      <Button
        icon="save"
        label={saveLabel}
        command
        fill
        loading={saving}
        disabled={disabled || !onSave}
        onPress={() => onSave?.()}
      />
      <View style={styles.actions}>
        <Button label="Cancel" size="sm" variant="plain" disabled={disabled} onPress={onCancel} />
        {onClear && (
          <Button
            label={clearLabel}
            command
            disabled={disabled}
            size="sm"
            variant="plain"
            onPress={onClear}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  editor: { gap: theme.space.lg },
  actions: {
    flexDirection: "row",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.space.sm,
  },
}));

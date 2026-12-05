import type { ComponentRef, ReactElement, Ref } from "react";
import { Platform, TextInput, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import type { ThemeColorName } from "@/theme/tokens";
import { Icon } from "./icon";
import { IconButton } from "./icon-button";

/** A search field for a long list in a sheet or a screen, with a clear control. */
export function SearchField({
  ref,
  value,
  onChangeText,
  onFocus,
  onBlur,
  placeholder,
  placeholderColor = "quaternaryLabel",
  accessibilityLabel,
  autoFocus = false,
  editable = true,
}: {
  ref?: Ref<ComponentRef<typeof TextInput>> | undefined;
  value: string;
  onChangeText: (value: string) => void;
  onFocus?: (() => void) | undefined;
  onBlur?: (() => void) | undefined;
  placeholder: string;
  placeholderColor?: ThemeColorName | undefined;
  accessibilityLabel: string;
  autoFocus?: boolean | undefined;
  editable?: boolean | undefined;
}): ReactElement {
  const theme = useAppTheme();
  const usesNativeClearButton = Platform.OS === "ios" && editable;
  return (
    <View style={styles.field}>
      <Icon name="search" size={16} color="tertiaryLabel" />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        placeholderTextColor={theme.colors[placeholderColor]}
        selectionColor={theme.colors.selection}
        selectionHandleColor={theme.colors.tint}
        cursorColor={theme.colors.tint}
        accessibilityLabel={accessibilityLabel}
        autoFocus={autoFocus}
        editable={editable}
        clearButtonMode={usesNativeClearButton ? "always" : "never"}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="search"
        style={styles.input}
      />
      {!usesNativeClearButton && value.length > 0 ? (
        <IconButton
          icon="x-circle-fill"
          size={18}
          color="quaternaryLabel"
          accessibilityLabel="Clear the search"
          onPress={() => onChangeText("")}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme, rt) => ({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: Math.max(42, Math.ceil(theme.type.body.lineHeight * rt.fontScale) + theme.space.sm),
    paddingLeft: theme.space.md,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  input: {
    flex: 1,
    alignSelf: "stretch",
    paddingVertical: 0,
    paddingRight: theme.space.sm,
    color: theme.colors.label,
    ...theme.type.body,
  },
}));

import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";

/**
 * The save warning of a group of pending comments, such as review comments or comments on cited
 * passages, as the desktop composer line. The feedback chips of the composer show the comments.
 */
export function PendingCommentsWarning({ warning }: { warning: string }): ReactElement {
  const theme = useAppTheme();
  // The desktop warning: `text-amber-700 dark:text-amber-300`.
  const warningColor = theme.scheme === "dark" ? theme.palette.amber300 : theme.palette.amber700;
  return (
    <View style={styles.line} accessibilityRole="alert">
      <Icon name="triangle-alert" size={14} colorValue={warningColor} />
      <Text variant="caption2" style={[styles.text, { color: warningColor }]}>
        {warning}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    paddingHorizontal: theme.space.md,
    paddingTop: 10,
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fonts.sans.regular,
    fontWeight: "400",
    fontSize: 11,
    lineHeight: 15,
  },
}));

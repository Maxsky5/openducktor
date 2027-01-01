import type { ReactElement, ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";

/**
 * The desktop `AgentChatNoticeRow`: an info row above the composer with its actions and the error
 * of the last action, such as an interrupted turn or a missing worktree.
 */
export function SessionOfferRow({
  title,
  detail,
  error,
  children,
}: {
  title: string;
  detail: string;
  error: string | null;
  /** The actions at the end of the row. */
  children: ReactNode;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.offer}>
      <View style={styles.icon}>
        <Icon name="info" size={16} colorValue={theme.desktop.infoAccent} />
      </View>
      <View style={styles.text} accessible accessibilityLabel={`${title} ${detail}`}>
        <Text variant="callout" weight="medium" style={styles.foreground}>
          {title}
        </Text>
        <Text variant="footnote" style={styles.foreground}>
          {detail}
        </Text>
      </View>
      <View style={styles.action}>{children}</View>
      {error ? (
        <Text variant="footnote" selectable accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  offer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.space.md,
    rowGap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.infoBorder,
    backgroundColor: theme.desktop.infoSurface,
  },
  icon: { alignSelf: "flex-start", paddingTop: 2 },
  text: { flex: 1, minWidth: 160 },
  foreground: { color: theme.desktop.infoSurfaceForeground },
  action: { marginLeft: "auto", flexDirection: "row", gap: theme.space.sm },
  error: { width: "100%", color: theme.desktop.destructiveMuted },
}));

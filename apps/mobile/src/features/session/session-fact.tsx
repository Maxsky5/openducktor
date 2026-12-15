import type { ReactElement, ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { Text } from "@/ui/text";

/**
 * One labeled fact of a session: its label, its icon in a fixed slot, and its value. The slot
 * keeps the values of every row on one edge, whatever the width of each icon.
 */
export function SessionFact({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.value}>
        <View style={styles.iconSlot}>{icon}</View>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme, rt) => ({
  fact: {
    flexDirection: rt.fontScale > 1.2 ? "column" : "row",
    alignItems: rt.fontScale > 1.2 ? "stretch" : "center",
    gap: rt.fontScale > 1.2 ? theme.space.xxs : theme.space.lg,
    minHeight: 24,
  },
  // The desktop label column: `text-muted-foreground`.
  label: {
    ...sansWeight("regular"),
    width: rt.fontScale > 1.2 ? "auto" : 84,
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.mutedForeground,
  },
  value: {
    flex: rt.fontScale > 1.2 ? 0 : 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minWidth: 0,
  },
  // The widest icon, the 18-point workspace tile, with room on each side.
  iconSlot: { width: 20, alignItems: "center", justifyContent: "center" },
}));

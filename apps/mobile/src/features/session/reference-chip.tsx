import type { SessionChipRuntime } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { RuntimeIcon } from "@/ui/brand-icons";
import type { AgentFileSearchResultKind } from "@openducktor/core";
import { memo, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { SessionRoleGlyph } from "./session-role-glyph";
import {
  type ReferenceChipKind,
  referenceChipColors,
  referenceChipIcon,
  unavailableChipColors,
} from "./reference-chip-paint";

export function SessionChipRuntimeIcon({
  runtime,
  size,
}: {
  runtime: SessionChipRuntime;
  size: number;
}): ReactElement {
  return (
    <View accessible accessibilityLabel={runtime.label}>
      <RuntimeIcon runtimeKind={runtime.kind} size={size} />
    </View>
  );
}

export type ReferenceChipProps = {
  kind: ReferenceChipKind;
  label: string;
  /** The file kind of a file chip. It picks the icon. */
  fileKind?: AgentFileSearchResultKind | undefined;
  /** `compact` is the desktop message queue size: 20 high with 11-point text. */
  size?: "default" | "compact";
  /** A control at the end of the chip, such as a remove button in the composer. */
  trailing?: ReactNode;
  /** Shows a chip that opens nothing in muted colors, such as a session that is not available. */
  unavailable?: boolean;
  runtime?: SessionChipRuntime | undefined;
  /** The role of a task session chip, which picks its role icon. */
  sessionRole?: string | null;
};

/**
 * A file, skill, subagent, or Slash Command reference as the desktop chip: a capsule 24 high with
 * a 14-point icon and a 12-point medium label. It can sit inline in a text.
 */
export const ReferenceChip = memo(function ReferenceChip({
  kind,
  label,
  fileKind = "default",
  size = "default",
  trailing,
  unavailable = false,
  runtime,
  sessionRole = null,
}: ReferenceChipProps): ReactElement {
  const theme = useAppTheme();
  const colors = unavailable ? unavailableChipColors(theme) : referenceChipColors(theme, kind);
  const icon = referenceChipIcon(kind, fileKind);
  const compact = size === "compact";
  const iconSize = compact ? 12 : 14;
  return (
    <View
      style={[
        styles.chip,
        compact ? styles.compactChip : styles.defaultChip,
        { backgroundColor: colors.backgroundColor, borderColor: colors.borderColor },
      ]}
    >
      {runtime ? (
        <SessionChipRuntimeIcon runtime={runtime} size={iconSize} />
      ) : kind === "session_task" ? (
        <SessionRoleGlyph role={sessionRole} size={iconSize} color={colors.color} />
      ) : icon ? (
        <Icon name={icon} size={iconSize} colorValue={colors.color} />
      ) : null}
      <Text
        numberOfLines={1}
        ellipsizeMode="middle"
        style={[
          styles.label,
          compact ? styles.compactLabel : styles.defaultLabel,
          { color: colors.color },
        ]}
      >
        {label}
      </Text>
      {trailing}
    </View>
  );
});

const COMPACT_LABEL_HEIGHT = 14;

const styles = StyleSheet.create((theme, rt) => ({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: theme.radius.pill,
  },
  // Messages and composers render many chips, so a chip picks plain style entries for its size
  // instead of stylesheet variants, which run native code on each render.
  // Inline attachments can constrain the height. Keep the scaled line and both borders visible.
  compactChip: {
    minHeight: Math.max(20, COMPACT_LABEL_HEIGHT * rt.fontScale + 2),
    gap: 4,
    paddingHorizontal: 8,
  },
  defaultChip: { minHeight: 24, gap: 6, paddingHorizontal: 10, paddingVertical: 3 },
  label: {
    flexShrink: 1,
    fontFamily: theme.fonts.sans.medium,
    fontWeight: "500",
  },
  compactLabel: { fontSize: 11, lineHeight: COMPACT_LABEL_HEIGHT },
  defaultLabel: { fontSize: 12, lineHeight: 16 },
}));

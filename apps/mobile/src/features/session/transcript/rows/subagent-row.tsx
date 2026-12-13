import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { describeSubagent, type SubagentTone } from "@/features/session/panels/subagent-rows";
import { useAppTheme } from "@/theme/app-theme-context";
import { mixColors, withAlpha } from "@/theme/color-alpha";
import { themeStyleCache } from "@/theme/theme-style-cache";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useSessionSelector } from "../../use-session-selector";
import { ToolRunningBars } from "./tool-status";
import { useTranscriptRows } from "../transcript-rows-context";

const CHEVRON_SIZE = 16;
const RUNTIME_SIZE = 18;

const STATUS_ICONS = {
  pending: "clock",
  success: "check",
  cancelled: "circle-slash",
  destructive: "circle-alert",
  warning: "circle-pause",
} as const;

const statusStyles = themeStyleCache(({ desktop }, tone: SubagentTone) => {
  const accent = {
    pending: desktop.mutedForeground,
    running: desktop.infoMuted,
    success: desktop.successMuted,
    cancelled: desktop.cancelledMuted,
    destructive: desktop.destructive,
    warning: desktop.warningMuted,
  }[tone];
  const tint = mixColors(desktop.chatSurface, accent, 0.1);
  return {
    surface: { backgroundImage: `linear-gradient(90deg, ${desktop.chatSurface} 55%, ${tint})` },
    ink: { color: mixColors(accent, desktop.foreground, 0.18) },
  };
});

export const SubagentRow = memo(function SubagentRow({
  meta,
  pendingCount,
  timeLabel,
}: {
  meta: SubagentMeta;
  pendingCount: number;
  timeLabel: string;
}): ReactElement {
  const theme = useAppTheme();
  const { parentSession, onOpenSubagent } = useTranscriptRows();
  const target = useMemo(
    () => toSubagentTranscriptTarget({ ...meta, parentSession }),
    [meta, parentSession],
  );
  const subagent = describeSubagent(meta, target, pendingCount);
  const { surface, ink } = statusStyles(theme, subagent.tone);
  const title = useSessionSelector(target, (child) => child?.title?.trim()) || subagent.name;
  const runtime = meta.sourceSession ?? parentSession;
  const profiles = useHostRuntimeProfiles();
  const profile = resolveSessionProfileBadge({
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    profiles,
  });
  const duration = subagent.durationMs === null ? null : formatAgentDuration(subagent.durationMs);
  const task = subagent.summary ?? title;
  const details = [task !== subagent.name && subagent.name, subagent.mode]
    .filter(Boolean)
    .join(" · ");
  const label = [task, profile.ariaLabel, details, subagent.statusLabel, duration, timeLabel]
    .filter(Boolean)
    .join(", ");
  const content = (
    <>
      <RuntimeIcon runtimeKind={runtime.runtimeKind} size={RUNTIME_SIZE} />
      <View style={styles.identity}>
        <Text variant="subhead" weight="medium" numberOfLines={2}>
          {task}
        </Text>
        {details ? (
          <Text variant="caption1" tone="secondary" numberOfLines={1}>
            {details}
          </Text>
        ) : null}
      </View>
      <View style={styles.timing}>
        <View style={styles.status}>
          {subagent.tone === "running" ? (
            <ToolRunningBars color={ink.color} />
          ) : (
            <Icon name={STATUS_ICONS[subagent.tone]} size={14} colorValue={ink.color} />
          )}
          {duration ? (
            <Text variant="caption1" weight="semibold" tabular style={ink}>
              {duration}
            </Text>
          ) : null}
        </View>
        {timeLabel ? (
          <Text variant="caption2" tone="secondary" tabular>
            {timeLabel}
          </Text>
        ) : null}
      </View>
    </>
  );
  return (
    <View style={[styles.card, surface]}>
      {target ? (
        <Touchable
          feedback="highlight"
          radius={theme.radius.md}
          onPress={() => onOpenSubagent({ ...target, title })}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint="Opens the read-only subagent transcript."
          style={styles.row}
        >
          {content}
          <Icon name="chevron-right" size={CHEVRON_SIZE} color="secondaryLabel" />
        </Touchable>
      ) : (
        <View
          accessible
          accessibilityRole="text"
          accessibilityLabel={label}
          style={[styles.row, styles.withoutChevron]}
        >
          {content}
        </View>
      )}
      {subagent.error ? (
        <Text variant="subhead" weight="medium" selectable style={styles.error}>
          {subagent.error}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "stretch",
    marginVertical: theme.space.xs,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    backgroundColor: theme.desktop.chatSurface,
    borderWidth: 1,
    borderColor: withAlpha(theme.desktop.mutedForeground, 0.3),
  },
  row: {
    minHeight: theme.touchTarget,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    gap: theme.space.sm,
  },
  withoutChevron: { paddingEnd: theme.space.md + theme.space.sm + CHEVRON_SIZE },
  identity: { flex: 1, gap: theme.space.xxs },
  timing: { alignItems: "flex-end", gap: theme.space.xxs },
  status: { flexDirection: "row", alignItems: "center", gap: theme.space.xs, minHeight: 18 },
  error: {
    paddingStart: theme.space.md + RUNTIME_SIZE + theme.space.sm,
    paddingEnd: theme.space.md,
    paddingBottom: theme.space.sm,
    color: theme.desktop.destructive,
  },
}));

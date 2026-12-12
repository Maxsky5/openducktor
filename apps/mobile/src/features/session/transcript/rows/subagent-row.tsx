import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { describeSubagent, subagentPillColors } from "@/features/session/panels/subagent-rows";
import { useAppTheme } from "@/theme/app-theme-context";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useSessionSelector } from "../../use-session-selector";
import { ToolTiming } from "./row-parts";
import { useTranscriptRows } from "../transcript-rows-context";

const CHEVRON_SIZE = 16;

const STATUS_ICONS = {
  pending: "clock",
  success: "circle-check",
  cancelled: "circle-slash",
  destructive: "circle-alert",
  warning: "triangle-alert",
} as const;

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
  const title = useSessionSelector(target, (child) => child?.title?.trim()) || subagent.name;
  const runtime = meta.sourceSession ?? parentSession;
  const profiles = useHostRuntimeProfiles();
  const profile = resolveSessionProfileBadge({
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    profiles,
  });
  const statusColor = subagentPillColors(theme, subagent.tone).text;
  const duration = subagent.durationMs === null ? null : formatAgentDuration(subagent.durationMs);
  const task = subagent.summary ?? title;
  const details = [task !== subagent.name && subagent.name, subagent.mode]
    .filter(Boolean)
    .join(" · ");
  const label = [task, profile.ariaLabel, details, subagent.statusLabel, duration, timeLabel]
    .filter(Boolean)
    .join(", ");
  const icon = <RuntimeIcon runtimeKind={runtime.runtimeKind} size={14} />;
  const content = (
    <View style={styles.content}>
      <View style={styles.identity}>
        <View style={styles.line}>
          {!details && icon}
          <Text variant="subhead" weight="medium" numberOfLines={2} style={styles.shrink}>
            {task}
          </Text>
        </View>
        {details ? (
          <View style={styles.line}>
            {icon}
            <Text variant="caption1" tone="secondary" numberOfLines={1} style={styles.shrink}>
              {details}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.facts}>
        <View style={styles.line}>
          {subagent.tone === "running" ? (
            <LoaderSpinner size={14} color={statusColor} />
          ) : (
            <Icon name={STATUS_ICONS[subagent.tone]} size={14} colorValue={statusColor} />
          )}
          <Text variant="caption1" weight="medium" style={{ color: statusColor }}>
            {subagent.statusLabel}
          </Text>
        </View>
        <ToolTiming activity={null} durationMs={subagent.durationMs} timeLabel={timeLabel} />
      </View>
    </View>
  );
  return (
    <View style={styles.card}>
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
    backgroundColor: theme.desktop.raised,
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
  content: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.space.sm,
    rowGap: theme.space.xs,
  },
  identity: { flexGrow: 1, flexShrink: 1, flexBasis: 128, gap: theme.space.xxs },
  line: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
  facts: { marginStart: "auto", alignItems: "flex-end", gap: theme.space.xxs },
  shrink: { flexShrink: 1 },
  error: {
    paddingHorizontal: theme.space.md,
    paddingBottom: theme.space.sm,
    color: theme.desktop.destructive,
  },
}));

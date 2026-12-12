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
import { useTranscriptRows } from "../transcript-rows-context";

const STATUS_ICONS = {
  pending: "clock",
  success: "circle-check",
  cancelled: "circle-slash",
  destructive: "circle-alert",
  warning: "triangle-alert",
} as const;

const RUNTIME_SIZE = 32;

export const SubagentRow = memo(function SubagentRow({
  meta,
  pendingCount,
}: {
  meta: SubagentMeta;
  pendingCount: number;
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
  const label = [task, profile.ariaLabel, details, subagent.statusLabel, duration]
    .filter(Boolean)
    .join(", ");
  const content = (
    <>
      <View style={styles.runtime}>
        <RuntimeIcon runtimeKind={runtime.runtimeKind} size={16} />
      </View>
      <View style={styles.facts}>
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
        <View style={styles.status}>
          {subagent.tone === "running" ? (
            <LoaderSpinner size={14} color={statusColor} />
          ) : (
            <Icon name={STATUS_ICONS[subagent.tone]} size={14} colorValue={statusColor} />
          )}
          <Text variant="caption1" tone="secondary" tabular style={styles.shrink}>
            {subagent.statusLabel}
            {duration && (meta.status === "completed" ? " in " : " · ")}
            {duration}
          </Text>
        </View>
      </View>
      {target ? <Icon name="chevron-right" size={16} color="secondaryLabel" /> : null}
    </>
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
        </Touchable>
      ) : (
        <View accessible accessibilityRole="text" accessibilityLabel={label} style={styles.row}>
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
  runtime: {
    width: RUNTIME_SIZE,
    height: RUNTIME_SIZE,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.desktop.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  facts: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: theme.space.sm,
    rowGap: theme.space.xs,
  },
  identity: { flexGrow: 1, flexBasis: 160, flexShrink: 1, gap: theme.space.xxs },
  status: { flexDirection: "row", alignItems: "center", gap: theme.space.xs, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  error: {
    paddingStart: theme.space.md + RUNTIME_SIZE + theme.space.sm,
    paddingEnd: theme.space.md,
    paddingBottom: theme.space.sm,
    color: theme.desktop.destructive,
  },
}));

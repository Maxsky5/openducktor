import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  describeSubagent,
  subagentPillColors,
  type SubagentTone,
} from "@/features/session/panels/subagent-rows";
import { useAppTheme } from "@/theme/app-theme-context";
import { StatusDot } from "@/ui/badge";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useSessionSelector } from "../../use-session-selector";
import { useTranscriptRows } from "../transcript-rows-context";

const CHEVRON_SIZE = 16;
const RUNTIME_SIZE = 18;

const STATUS_ICONS = {
  pending: "clock",
  cancelled: "circle-slash",
  destructive: "circle-alert",
  warning: "triangle-alert",
} as const;

function SubagentStatus({ tone }: { tone: SubagentTone }): ReactElement {
  const theme = useAppTheme();
  if (tone === "running" || tone === "success") {
    return <StatusDot tone={tone} pulse={tone === "running"} size={10} />;
  }
  return (
    <Icon name={STATUS_ICONS[tone]} size={14} colorValue={subagentPillColors(theme, tone).text} />
  );
}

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
      {duration || timeLabel ? (
        <View style={styles.timing}>
          {duration ? (
            <Text variant="caption2" tone="secondary" tabular>
              {duration}
            </Text>
          ) : null}
          {timeLabel ? (
            <Text variant="caption2" tone="secondary" tabular>
              {timeLabel}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={styles.status}>
        <SubagentStatus tone={subagent.tone} />
      </View>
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
  identity: { flex: 1, gap: theme.space.xxs },
  timing: { alignItems: "flex-end", gap: theme.space.xxs },
  status: { width: 14, alignItems: "center" },
  error: {
    paddingStart: theme.space.md + RUNTIME_SIZE + theme.space.sm,
    paddingEnd: theme.space.md,
    paddingBottom: theme.space.sm,
    color: theme.desktop.destructive,
  },
}));

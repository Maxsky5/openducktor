import { SubagentAction, SubagentFacts } from "../../subagent-run";
import { subagentClock } from "../../subagent-clock";
import type { RuntimeKind } from "@openducktor/contracts";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { subagentCardDetail } from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { useSubagentDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import {
  describeSubagent,
  subagentCardLabel,
  type SubagentView,
} from "@/features/session/panels/subagent-rows";
import { useFontScale } from "@/ui/window-metrics";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { AnchoredPopover, useAnchoredPopover } from "@/ui/anchored-popover";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { POPOVER_EDGE } from "@/ui/popover-placement";
import { StatusDot } from "@/ui/status-dot";
import { Text } from "@/ui/text";
import { Touchable, type TouchableProps } from "@/ui/touchable";
import { SessionFact } from "../../session-fact";
import { useSessionSelector } from "../../use-session-selector";
import { useSubagentMeta } from "../transcript-row-state";
import { useTranscriptRows } from "../transcript-rows-context";
import { useRowVisible } from "../transcript-visibility";

const CHEVRON_SIZE = 16;
const RUNTIME_SIZE = 18;

const STATUS_COLORS = {
  pending: "mutedForeground",
  running: "statusRunning",
  success: "successAccent",
  cancelled: "cancelledMuted",
  destructive: "destructive",
  warning: "statusInputUnread",
} as const;

function SubagentIdentity({
  subagent,
  meta,
  detail,
}: {
  subagent: SubagentView;
  meta: SubagentMeta;
  detail: string;
}) {
  const fontScale = useFontScale();
  const large = !!meta.managed && fontScale > 1.2;
  const run = meta.managed?.run;
  let detailLines = large || run?.pendingInput.length ? 2 : 1;
  if (run?.problem) detailLines = large ? 8 : 6;
  return (
    <View style={styles.identity}>
      <Text variant="subhead" weight="medium" numberOfLines={large ? 2 : 1}>
        {subagent.summary ?? subagent.name}
      </Text>
      <Text
        variant="caption1"
        tone={subagent.tone === "destructive" ? "red" : "secondary"}
        numberOfLines={detailLines}
      >
        {detail}
      </Text>
    </View>
  );
}

export const SubagentRow = memo(function SubagentRow({
  meta: initialMeta,
  pendingCount,
  timeLabel,
  rowKey,
}: {
  meta: SubagentMeta;
  pendingCount: number;
  timeLabel: string;
  rowKey: string;
}): ReactElement {
  const theme = useAppTheme();
  const { parentSession, onOpenSubagent, rowState } = useTranscriptRows();
  const meta = useSubagentMeta(rowState, initialMeta);
  const target = useMemo(
    () => toSubagentTranscriptTarget({ ...meta, parentSession }),
    [meta, parentSession],
  );
  const subagent = describeSubagent(meta, target, pendingCount);
  const statusColor = STATUS_COLORS[subagent.tone];
  const { trigger, show, view } = useAnchoredPopover(({ width, height, fontScale }) => ({
    width: Math.min(340 * fontScale, width - POPOVER_EDGE * 2),
    // Prompts and recovery steps can span many lines. Prefer the side with more room.
    height: meta.managed ? height : 220 * fontScale,
  }));
  const title =
    useSessionSelector(target?.subagentId ? null : target, (child) => child?.title?.trim()) ||
    subagent.name;
  const runtime = meta.managed?.run?.model ?? meta.sourceSession ?? parentSession;
  const profiles = useHostRuntimeProfiles();
  const profile = resolveSessionProfileBadge({
    runtimeKind: runtime.runtimeKind,
    runtimeProfileId: runtime.runtimeProfileId,
    profiles,
  });
  const detail = subagentCardDetail(meta, pendingCount);
  return (
    <View ref={trigger} collapsable={false} style={styles.card}>
      <SubagentButton
        meta={meta}
        rowKey={rowKey}
        timeLabel={timeLabel}
        label={(duration) =>
          subagentCardLabel(subagent, detail, profile.ariaLabel, duration, timeLabel)
        }
        feedback={target ? "highlight" : "none"}
        radius={theme.radius.md}
        onPress={target ? () => onOpenSubagent({ ...target, title }) : undefined}
        onLongPress={show}
        delayLongPress={500}
        accessibilityRole={target ? "button" : "text"}
        accessibilityHint={
          target
            ? meta.managed
              ? "Opens the subagent session. Long press for details."
              : "Opens the read-only subagent transcript. Long press for details."
            : "Long press for subagent details."
        }
        style={[styles.row, !target && styles.withoutChevron]}
      >
        <View>
          <RuntimeIcon runtimeKind={runtime.runtimeKind} size={RUNTIME_SIZE} />
          <View style={styles.dot}>
            <StatusDot color={statusColor} running={subagent.tone === "running"} />
          </View>
        </View>
        <SubagentIdentity subagent={subagent} meta={meta} detail={detail} />
      </SubagentButton>
      {meta.managed?.run && meta.managed.controls && (
        <SubagentAction scope={meta.managed.controls} run={meta.managed.run} />
      )}
      <AnchoredPopover popover={view} accessibilityLabel="Subagent details">
        {() => (
          <SubagentDetails
            subagent={subagent}
            meta={meta}
            runtimeKind={runtime.runtimeKind}
            runtimeLabel={profile.runtimeLabel}
          />
        )}
      </AnchoredPopover>
    </View>
  );
});

/** Only the time and the button's screen reader label change on each tick. */
function SubagentButton({
  meta,
  rowKey,
  timeLabel,
  label,
  children,
  ...props
}: TouchableProps & {
  meta: SubagentMeta;
  rowKey: string;
  timeLabel: string;
  label: (duration: string | null) => string;
}): ReactElement {
  const { visibleRows } = useTranscriptRows();
  const visible = useRowVisible(visibleRows, meta.status === "running" ? rowKey : null);
  const duration = useSubagentDuration(meta, subagentClock, visible);
  return (
    <Touchable {...props} accessibilityLabel={label(duration)}>
      {children}
      <SubagentTiming duration={duration} timeLabel={timeLabel} />
      {props.onPress ? (
        <Icon name="chevron-right" size={CHEVRON_SIZE} color="secondaryLabel" />
      ) : null}
    </Touchable>
  );
}

function SubagentTiming({
  duration,
  timeLabel,
}: {
  duration: string | null;
  timeLabel: string;
}): ReactElement | null {
  if (!duration && !timeLabel) return null;
  return (
    <View style={styles.timing}>
      {duration ? (
        <Text variant="subhead" weight="medium" tabular>
          {duration}
        </Text>
      ) : null}
      {timeLabel ? (
        <Text variant="footnote" tone="secondary" tabular>
          {timeLabel}
        </Text>
      ) : null}
    </View>
  );
}

function SubagentDetails({
  subagent,
  meta,
  runtimeKind,
  runtimeLabel,
}: {
  subagent: SubagentView;
  meta: SubagentMeta;
  runtimeKind: RuntimeKind;
  runtimeLabel: string;
}): ReactElement {
  return (
    <ScrollView contentContainerStyle={styles.details}>
      <Text variant="subhead" weight="semibold">
        {subagent.summary ?? subagent.name}
      </Text>
      <SessionFact label="Type" icon={<Icon name="bot" size={16} color="secondaryLabel" />}>
        <Text variant="footnote" weight="medium" style={styles.value}>
          {meta.managed ? "OpenDucktor subagent" : "Native subagent"}
        </Text>
      </SessionFact>
      {!meta.managed && (
        <SessionFact label="Agent" icon={<Icon name="bot" size={16} color="secondaryLabel" />}>
          <Text variant="footnote" weight="medium" style={styles.value}>
            {subagent.name}
          </Text>
        </SessionFact>
      )}
      {meta.managed?.run && <SubagentFacts run={meta.managed.run} />}
      {subagent.mode ? (
        <SessionFact label="Mode" icon={<Icon name="layers" size={16} color="secondaryLabel" />}>
          <Text variant="footnote" weight="medium" style={styles.value}>
            {subagent.mode}
          </Text>
        </SessionFact>
      ) : null}
      <SessionFact label="Runtime" icon={<RuntimeIcon runtimeKind={runtimeKind} size={16} />}>
        <Text variant="footnote" weight="medium" style={styles.value}>
          {runtimeLabel}
        </Text>
      </SessionFact>
      <SessionFact label="State" icon={<StatusDot color={STATUS_COLORS[subagent.tone]} />}>
        <Text variant="footnote" weight="medium" style={styles.value}>
          {subagent.statusLabel}
        </Text>
      </SessionFact>
      {subagent.error ? (
        <Text variant="footnote" tone="red" selectable>
          {subagent.error}
        </Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "stretch",
    marginVertical: theme.space.xs,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    backgroundColor: theme.desktop.chatSurface,
    borderWidth: 1,
    borderColor: withAlpha(theme.desktop.mutedForeground, 0.25),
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
  dot: {
    position: "absolute",
    top: -4,
    right: -4,
    padding: 1,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.desktop.chatSurface,
  },
  details: { padding: theme.space.md, gap: theme.space.sm },
  value: { flexShrink: 1 },
}));

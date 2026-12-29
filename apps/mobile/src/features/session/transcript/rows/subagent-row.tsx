import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { subagentControls } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useNativeModelPresentation } from "@openducktor/frontend-core/sessions/session-view/use-run-presentation";
import {
  RunHeading,
  RunModel,
  RunText,
  SubagentAction,
  SubagentIcon,
  SubagentRunDetails,
} from "../../subagent-run";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { subagentClock } from "../../subagent-clock";
import type { RuntimeKind, SubagentRun } from "@openducktor/contracts";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { subagentCardDetail } from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { isSubagentActive } from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import { useSubagentDuration } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { toSubagentTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import { memo, type ReactElement, use, useMemo } from "react";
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
import { AnchoredPopover, type PopoverView, useAnchoredPopover } from "@/ui/anchored-popover";
import { Icon } from "@/ui/icon";
import { POPOVER_EDGE } from "@/ui/popover-placement";
import { Text } from "@/ui/text";
import { Touchable, type TouchableProps } from "@/ui/touchable";
import { ChildNavigationContext } from "../../child-navigation";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import { useSubagentMeta } from "../transcript-row-state";
import { useTranscriptRows } from "../transcript-rows-context";
import { useRowVisible } from "../transcript-visibility";

const CHEVRON_SIZE = 16;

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
  const large = fontScale > 1.2;
  const run = meta.managed?.run;
  const detailLines = large || run?.pendingInput.length || run?.problem ? 2 : 1;
  return (
    <View style={!large && styles.identity}>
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
  // The tool call screen shows this row without the child sessions of the session screen.
  const preload = use(ChildNavigationContext)?.preload;
  const managed = meta.managed;
  const controls = subagentControls(managed?.controls, managed?.run, true);
  const subagent = describeSubagent(meta, target, pendingCount);
  const { trigger, show, view } = useAnchoredPopover(({ width, height, fontScale }) => ({
    width: Math.min(400 * fontScale, width - POPOVER_EDGE * 2),
    // Prompts and recovery steps can span many lines. Prefer the side with more room.
    height: meta.managed ? height : 220 * fontScale,
  }));
  const title =
    useSessionSelector(target?.subagentId ? null : target, (child) => child?.title?.trim()) ||
    subagent.name;
  const runtime = meta.managed?.run?.model ?? meta.sourceSession ?? parentSession;
  const profiles = useHostRuntimeProfiles(parentSession.runnerId);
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
        icon={<SubagentIcon runtimeKind={runtime.runtimeKind} tone={subagent.tone} />}
        label={(duration) =>
          subagentCardLabel(subagent, detail, profile.ariaLabel, duration, timeLabel)
        }
        feedback="highlight"
        radius={theme.radius.md}
        onPressIn={target ? () => preload?.(target) : undefined}
        onPress={target ? () => onOpenSubagent({ ...target, title }) : undefined}
        onLongPress={show}
        delayLongPress={500}
        accessibilityRole="button"
        accessibilityHint={
          target
            ? meta.managed
              ? "Opens the subagent session. Long press for details."
              : "Opens the read-only subagent transcript. Long press for details."
            : "Shows subagent details."
        }
        style={styles.row}
      >
        <SubagentIdentity subagent={subagent} meta={meta} detail={detail} />
      </SubagentButton>
      {controls && <SubagentAction controls={controls} />}
      {view.placement &&
        (meta.managed?.run ? (
          <RunPreview run={meta.managed.run} status={subagent.statusLabel} popover={view} />
        ) : (
          <SubagentDetails
            popover={view}
            subagent={subagent}
            meta={meta}
            runtimeKind={runtime.runtimeKind}
            runtimeLabel={profile.runtimeLabel}
          />
        ))}
    </View>
  );
});

/** Only the time and the button's screen reader label change on each tick. */
function SubagentButton({
  meta,
  rowKey,
  timeLabel,
  label,
  icon,
  children,
  ...props
}: TouchableProps & {
  meta: SubagentMeta;
  rowKey: string;
  timeLabel: string;
  icon: ReactElement;
  label: (duration: string | null) => string;
}): ReactElement {
  const { visibleRows } = useTranscriptRows();
  const visible = useRowVisible(visibleRows, isSubagentActive(meta) ? rowKey : null);
  const large = useFontScale() > 1.2;
  const duration = useSubagentDuration(meta, subagentClock, visible);
  return (
    <Touchable
      {...props}
      onPress={props.onPress ?? props.onLongPress}
      accessibilityLabel={label(duration)}
    >
      {icon}
      <View style={large ? styles.stacked : styles.main}>
        {children}
        <SubagentTiming duration={duration} timeLabel={timeLabel} large={large} />
      </View>
      {props.onPress ? (
        <Icon name="chevron-right" size={CHEVRON_SIZE} color="secondaryLabel" />
      ) : null}
    </Touchable>
  );
}

function SubagentTiming({
  duration,
  timeLabel,
  large,
}: {
  large: boolean;
  duration: string | null;
  timeLabel: string;
}): ReactElement | null {
  if (!duration && !timeLabel) return null;
  if (large)
    return (
      <Text variant="caption1" tone="secondary" tabular>
        {[duration, timeLabel].filter(Boolean).join(" · ")}
      </Text>
    );
  return (
    <View style={styles.timing}>
      {duration ? (
        <Text variant="footnote" weight="medium" tabular>
          {duration}
        </Text>
      ) : null}
      {timeLabel ? (
        <Text variant="caption1" tone="secondary" tabular>
          {timeLabel}
        </Text>
      ) : null}
    </View>
  );
}

// Android renders the popover outside the session and query providers.
function RunPreview({
  run,
  status,
  popover,
}: {
  run: SubagentRun;
  status: string;
  popover: PopoverView;
}) {
  const { workspaceId, workingDirectory, parentSession } = useTranscriptRows();
  const scope = useSessionMentionScope(workspaceId, null, workingDirectory, parentSession.runnerId);
  return <SubagentRunDetails run={run} status={status} modelScope={scope} popover={popover} />;
}

type DetailProps = {
  subagent: SubagentView;
  meta: SubagentMeta;
  runtimeKind: RuntimeKind;
  runtimeLabel: string;
  popover: PopoverView;
};

function SubagentDetails(props: DetailProps) {
  const target = props.subagent.session;
  return !props.meta.managed && target?.sessionScope ? (
    <NativeDetails {...props} target={target} />
  ) : (
    <DetailPopover {...props} />
  );
}

function NativeDetails({
  target,
  ...props
}: DetailProps & { target: AgentSessionTranscriptTarget }) {
  const { modelCatalog } = useTranscriptRows();
  const native = useNativeModelPresentation(target, modelCatalog);
  return <DetailPopover {...props} native={native} />;
}

function DetailPopover({
  subagent,
  meta,
  runtimeKind,
  runtimeLabel,
  popover,
  native,
}: DetailProps & { native?: ReturnType<typeof useNativeModelPresentation> }) {
  const excerpt = subagent.error ?? meta.responsePreview;
  return (
    <AnchoredPopover popover={popover} accessibilityLabel="Subagent details">
      {() => (
        <ScrollView contentContainerStyle={styles.details}>
          <RunHeading title={subagent.summary ?? subagent.name} status={subagent.statusLabel} />
          <View style={styles.line}>
            {!native?.model && (
              <View accessible accessibilityLabel={runtimeLabel} accessibilityRole="image">
                <SubagentIcon runtimeKind={runtimeKind} tone={subagent.tone} />
              </View>
            )}
            {!meta.managed && subagent.summary && subagent.summary !== subagent.name && (
              <Text variant="footnote">{subagent.name}</Text>
            )}
            {subagent.mode && (
              <Text variant="footnote" tone="secondary">
                {subagent.mode}
              </Text>
            )}
          </View>
          {native?.model && <RunModel model={native.model} />}
          {native?.loading && (
            <Text variant="footnote" tone="secondary">
              Loading model…
            </Text>
          )}
          {native?.error && (
            <Text variant="footnote" tone="red">
              {native.error}
            </Text>
          )}
          {excerpt && (
            <RunText label={subagent.error ? "Error" : "Result"} error={!!subagent.error}>
              {excerpt}
            </RunText>
          )}
          {!meta.managed && meta.prompt && meta.prompt !== subagent.summary && (
            <RunText label="Prompt">{meta.prompt}</RunText>
          )}
          <Text variant="caption1" tone="secondary" style={styles.origin}>
            {meta.managed ? "OpenDucktor subagent" : "Native subagent"}
          </Text>
        </ScrollView>
      )}
    </AnchoredPopover>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "stretch",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    marginVertical: theme.space.xxs,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    backgroundColor: theme.desktop.chatSurface,
    borderWidth: 1,
    borderColor: withAlpha(theme.desktop.mutedForeground, 0.25),
  },
  origin: {
    borderTopColor: theme.desktop.border,
    borderTopWidth: theme.hairline,
    paddingTop: theme.space.sm,
  },
  row: {
    flexGrow: 1,
    flexBasis: "50%",
    minHeight: theme.touchTarget,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.xs,
    gap: theme.space.sm,
  },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  stacked: { flex: 1, gap: theme.space.xxs },
  identity: { flex: 1 },
  timing: { alignItems: "flex-end" },
  details: { padding: theme.space.md, gap: theme.space.sm },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.space.sm },
}));

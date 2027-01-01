import { plural } from "@openducktor/frontend-core/lib/plural";
import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/tool-duration";
import { readToolRunImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { getToolLifecyclePhase } from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import {
  countFailedCalls,
  type EarlierCalls,
  readEarlierCalls,
  readEarlierCallStep,
  readHideEarlierCallsLabel,
  readShowEarlierCallsLabel,
  readToolRunCallLine,
  readToolRunCountLabels,
  readToolRunStates,
  readToolRunTitle,
  type ToolRunCallLine,
  type ToolRunRow,
  type ToolRunState,
  type ToolRunTitle,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import { useRecyclingState } from "@shopify/flash-list";
import { useDevicePreferences } from "@/app-shell/app-services";
import {
  type ComponentRef,
  memo,
  type PropsWithChildren,
  type ReactElement,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { View, type ViewStyle } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { type AppTheme, FADE_IN, monoWeight, RISE_IN, sansWeight } from "@/theme/tokens";
import { Icon, type IconName } from "@/ui/icon";
import { useValueAtMount } from "@openducktor/frontend-core/lib/use-value-at-mount";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { type GlideHandle, GlideView } from "../glide-view";
import type { ToolRunListItem } from "../transcript-list-items";
import { useTranscriptRows } from "../transcript-rows-context";
import { messageTimeLabel } from "../transcript-text";
import { useDisclosure, useKeptHiddenCalls } from "./disclosure";
import { FoldReveal } from "./fold-reveal";
import { DisclosureMarker, ToolTiming } from "./row-parts";
import { ToolImageStrip } from "./tool-image-strip";
import { ToolCallIcon } from "./tool-status";
import { readLineTextState } from "./tool-run-line-text";
import { TOOL_STATUS } from "./tool-status-presentation";

/**
 * A run of consecutive tool run calls, as on desktop: shell commands, file lookups and edits, web
 * searches, and the calls of tools that show one line. Each run, also a run of one call, gets a
 * header line that folds it, so nothing moves when the next call comes. The calls show under it
 * along a guide line, each as one line with the icon of its tool in the color of its status. A
 * long run shows its latest calls under a line that shows the others. As on desktop, a part moves
 * only when it changes after it showed: a run that the reader opens fades its calls in, a call that
 * comes fades and rises in, and the text of a call fades in when the agent finished writing it.
 */

const TITLE_ICONS = {
  Shell: "square-terminal",
  Files: "file-search",
  Web: "globe",
  Tools: "wrench",
} as const satisfies Record<ToolRunTitle, IconName>;

export const ToolRunListRow = memo(function ToolRunListRow({
  item,
}: {
  item: ToolRunListItem;
}): ReactElement {
  const { desktop } = useAppTheme();
  const { workingDirectory } = useTranscriptRows();
  const collapseFinished = useDevicePreferences(
    (state) => state.preferences.collapseFinishedToolCalls,
  );
  const visibleCalls = useDevicePreferences((state) => state.preferences.toolGroupVisibleCalls);
  // A finished run that the agent wrote after folds, unless the reader opened it.
  const disclosure = useDisclosure(!(collapseFinished && item.settled), `${item.runKey}:tool-run`);
  const [keptHidden, chooseKeptHidden] = useKeptHiddenCalls(`${item.runKey}:kept-hidden`);
  const countLabels = readToolRunCountLabels(item);
  const title = readToolRunTitle(item);
  const earlier = readEarlierCalls(item.rows.length, keptHidden, visibleCalls);
  const states = readToolRunStates(item, !disclosure.open);
  const stripImages = useMemo(
    () => readToolRunImages(item.rows, workingDirectory),
    [item.rows, workingDirectory],
  );
  // The calls that the run showed when its row mounted for it. A call that comes later moves in.
  const [mountRowKeys] = useRecyclingState(
    () => new Set(item.rows.map((row) => row.key)),
    [item.runKey],
  );
  return (
    <View style={styles.run}>
      <Touchable
        feedback="highlight"
        radius={8}
        onPress={() => {
          // A long run shows its latest calls again when the reader opens it again.
          if (disclosure.open) chooseKeptHidden(undefined);
          disclosure.toggle();
        }}
        accessibilityRole="button"
        accessibilityLabel={[title, ...countLabels, ...states.map((state) => state.label)].join(
          ", ",
        )}
        accessibilityState={{ expanded: disclosure.open }}
        style={styles.header}
      >
        <Icon name={TITLE_ICONS[title]} size={14} colorValue={desktop.mutedForeground} />
        <Text style={[styles.headerTitle, { color: desktop.foreground }]}>{title}</Text>
        <Text numberOfLines={1} style={[styles.headerMeta, { color: desktop.mutedForeground }]}>
          {countLabels.join(" · ")}
        </Text>
        <DisclosureMarker
          open={disclosure.open}
          animated={disclosure.pressed}
          color={desktop.mutedForeground}
        />
        <Text numberOfLines={1} style={styles.headerStates}>
          {states.map((state, index) => (
            <Text
              key={state.key}
              style={[styles.headerState, { color: stateColor(state.key, desktop) }]}
            >
              {index > 0 ? " · " : ""}
              {state.label}
            </Text>
          ))}
        </Text>
      </Touchable>
      {/* The guide line runs under the kind icon of the header, and the calls start under its
          label. The calls grow and shrink with the run, and the rows around it move with them. */}
      <FoldReveal
        open={disclosure.open}
        resetKey={item.runKey}
        style={[styles.nested, { borderLeftColor: desktop.border }]}
      >
        <EarlierCallsBar item={item} earlier={earlier} onChoose={chooseKeptHidden} />
        <ToolRunCalls item={item} earlier={earlier} mountRowKeys={mountRowKeys} />
      </FoldReveal>
      {stripImages.length > 0 ? (
        <ToolImageStrip images={stripImages} rowKey={item.key} indented />
      ) : null}
    </View>
  );
});

/**
 * The calls of an open run. A long run shows its latest calls in a window of their height, as on
 * desktop: a new call comes in at the bottom, and the oldest shown call goes out at the top.
 */
function ToolRunCalls({
  item: { runKey, rows, settled },
  earlier: { earlierCallCount, shownEarlierCount },
  mountRowKeys,
}: {
  item: ToolRunListItem;
  earlier: EarlierCalls;
  /** The calls that the run showed when its row mounted for it. */
  mountRowKeys: ReadonlySet<string>;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const glide = useRef<GlideHandle>(null);
  const leavingLine = useRef<ComponentRef<typeof View>>(null);
  const known = useRef({ runKey, callCount: rows.length });
  const showsLatestOnly = earlierCallCount > 0 && shownEarlierCount === 0;
  // A settled run gets no new call, so no call leaves it.
  const hasLeavingCall = showsLatestOnly && !settled;
  useLayoutEffect(() => {
    const previous = known.current;
    known.current = { runKey, callCount: rows.length };
    const addedCount = previous.runKey === runKey ? rows.length - previous.callCount : 0;
    if (!showsLatestOnly || addedCount <= 0 || reducedMotion) return;
    const lineHeight = leavingLine.current?.getBoundingClientRect().height ?? 0;
    // The shown calls start where they were and move up by the new calls.
    if (lineHeight > 0) glide.current?.glideFrom(addedCount * lineHeight);
  }, [reducedMotion, rows.length, runKey, showsLatestOnly]);
  return (
    <View style={showsLatestOnly ? styles.latestCalls : null}>
      <GlideView ref={glide}>
        {rows.slice(hasLeavingCall ? earlierCallCount - 1 : earlierCallCount).map((row, index) => {
          const leaves = hasLeavingCall && index === 0;
          return (
            <View
              key={row.key}
              ref={leaves ? leavingLine : null}
              style={leaves ? styles.leavingCall : null}
              pointerEvents={leaves ? "none" : "auto"}
              accessibilityElementsHidden={leaves}
              importantForAccessibility={leaves ? "no-hide-descendants" : "auto"}
            >
              <ToolRunLine row={row} enters={!mountRowKeys.has(row.key)} />
            </View>
          );
        })}
      </GlideView>
    </View>
  );
}

/**
 * The line at the top of a long open run. It shows the earlier calls that the run hides, a page
 * at a time, with the failed calls among them. After the reader showed some, it also hides them
 * again. A run that hides no call has no such line.
 */
function EarlierCallsBar({
  item,
  earlier: { earlierCallCount, shownEarlierCount },
  onChoose,
}: {
  item: ToolRunListItem;
  earlier: EarlierCalls;
  onChoose: (keptHidden: number | undefined) => void;
}): ReactElement | null {
  const { desktop } = useAppTheme();
  if (earlierCallCount === 0 && shownEarlierCount === 0) return null;
  const failedCount = countFailedCalls(item.rows.slice(0, earlierCallCount));
  return (
    <View style={styles.earlierBar}>
      {earlierCallCount > 0 ? (
        <Touchable
          feedback="highlight"
          radius={8}
          onPress={() => onChoose(earlierCallCount - readEarlierCallStep(earlierCallCount))}
          accessibilityRole="button"
          style={[styles.earlier, styles.earlierShow]}
        >
          <Icon name="chevrons-up" size={14} colorValue={desktop.mutedForeground} />
          <Text numberOfLines={1} style={styles.earlierLabel}>
            <Text style={{ color: desktop.mutedForeground }}>
              {readShowEarlierCallsLabel(earlierCallCount)}
            </Text>
            {failedCount > 0 ? (
              <Text style={{ color: desktop.destructiveMuted }}>
                {" · "}
                {failedCount} failed
              </Text>
            ) : null}
          </Text>
        </Touchable>
      ) : null}
      {shownEarlierCount > 0 ? (
        <Touchable
          feedback="highlight"
          radius={8}
          onPress={() => onChoose(undefined)}
          accessibilityRole="button"
          style={styles.earlier}
        >
          <Icon name="chevrons-down-up" size={14} colorValue={desktop.mutedForeground} />
          <Text numberOfLines={1} style={[styles.earlierLabel, { color: desktop.mutedForeground }]}>
            {earlierCallCount > 0 ? "Hide" : readHideEarlierCallsLabel(shownEarlierCount)}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** The color of a state of a run in its header, as on desktop. */
const stateColor = (key: ToolRunState["key"], desktop: AppTheme["desktop"]): string => {
  if (key === "failed") return desktop.destructiveMuted;
  if (key === "cancelled") return desktop.cancelledMuted;
  return desktop.statusRunningForeground;
};

/**
 * A part that fades in when the value changes after the part mounted. A new value mounts the part
 * again, so a part that does not fade in is a plain view, which costs less to mount.
 */
function SwapIn({
  value,
  style,
  children,
}: PropsWithChildren<{ value: string; style: ViewStyle }>): ReactElement {
  const reducedMotion = useReducedMotion();
  const mountValue = useValueAtMount(value);
  return value !== mountValue && !reducedMotion ? (
    <Animated.View key={value} style={[style, FADE_IN]}>
      {children}
    </Animated.View>
  ) : (
    <View key={value} style={style}>
      {children}
    </View>
  );
}

/**
 * The content of a line. A line that came after its run showed fades and rises in. The others,
 * such as the lines of a run that scrolls into view, are plain views, which cost less to mount.
 * `enters` does not change for a mounted line.
 */
function LineEnter({ enters, children }: PropsWithChildren<{ enters: boolean }>): ReactElement {
  return enters ? (
    <Animated.View style={RISE_IN}>{children}</Animated.View>
  ) : (
    <View>{children}</View>
  );
}

/**
 * One call of a tool run: its status, its command or its tool and summary, the first line of its
 * error, and its timing. A press opens the call in the tool details sheet. The line renders again
 * only when its row changes.
 */
const ToolRunLine = memo(function ToolRunLine({
  row,
  enters,
}: {
  row: ToolRunRow;
  /** The call came after its run showed, so it fades and rises in. */
  enters: boolean;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const { openFullView, presentToolCall, workingDirectory } = useTranscriptRows();
  const entersAtMount = useValueAtMount(enters);
  const { message } = row;
  const { meta } = message;
  const phase = getToolLifecyclePhase(meta);
  const line = readToolRunCallLine(row, presentToolCall, workingDirectory);
  // The desktop line reads its status, its call, and its error preview.
  const accessibilityLabel = [
    TOOL_STATUS[phase].label,
    readLineLabel(line),
    line.errorPreview || null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <Touchable
      feedback="highlight"
      radius={8}
      onPress={() =>
        openFullView({
          kind: "tool",
          messageId: message.id,
          title: line.kind === "command" ? line.title : line.toolName,
        })
      }
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={readLineHint(line)}
      style={styles.line}
    >
      <LineEnter enters={entersAtMount && !reducedMotion}>
        {/* The icon and the timing stay on the first line of the call, on its middle. */}
        <View style={styles.firstLine}>
          <ToolCallIcon meta={meta} phase={phase} />
          <View style={styles.lineText}>
            {line.kind === "command" ? (
              <CommandLineText line={line} />
            ) : (
              <ToolCallLineText line={line} />
            )}
          </View>
          <CallLineEnd row={row} line={line} phase={phase} />
        </View>
        <CallErrorLine errorPreview={line.errorPreview} />
      </LineEnter>
    </Touchable>
  );
});

/** The end of the first line of a call: its changed lines, its cancel, and its timing. */
function CallLineEnd({
  row: { message },
  line,
  phase,
}: {
  row: ToolRunRow;
  line: ToolRunCallLine;
  phase: ReturnType<typeof getToolLifecyclePhase>;
}): ReactElement {
  const { desktop } = useAppTheme();
  const changes = line.kind === "call" ? line.changes : null;
  return (
    <>
      {changes && (changes.additions > 0 || changes.deletions > 0) ? (
        <Text style={styles.changes}>
          {changes.additions > 0 ? (
            <Text style={{ color: desktop.successMuted }}>+{changes.additions} </Text>
          ) : null}
          {changes.deletions > 0 ? (
            <Text style={{ color: desktop.destructiveMuted }}>-{changes.deletions}</Text>
          ) : null}
        </Text>
      ) : null}
      {phase === "cancelled" ? (
        <Text style={[styles.cancelled, { color: desktop.cancelledMuted }]}>Cancelled</Text>
      ) : null}
      <ToolTiming
        activity={null}
        durationMs={getToolDuration(message.meta, message.timestamp)}
        timeLabel={messageTimeLabel(message)}
      />
    </>
  );
}

/** The first line of the error of a call, under the call. A later error fades in. */
function CallErrorLine({ errorPreview }: { errorPreview: string | null }): ReactElement | null {
  const { desktop } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const mountHadError = useValueAtMount(errorPreview !== null);
  if (!errorPreview) return null;
  return (
    <Animated.View style={[styles.errorLine, !mountHadError && !reducedMotion ? FADE_IN : null]}>
      <Text numberOfLines={1} style={[styles.errorPreview, { color: desktop.destructiveMuted }]}>
        {errorPreview}
      </Text>
    </Animated.View>
  );
}

type CommandLine = Extract<ToolRunCallLine, { kind: "command" }>;
type CallLine = Extract<ToolRunCallLine, { kind: "call" }>;

/** What a screen reader reads of a line: the tool, and the command or the summary of the call. */
const readLineLabel = (line: ToolRunCallLine): string => {
  if (line.kind === "call") return `${line.name} ${line.summary}`.trim();
  const more = line.extraLineCount > 0 ? `, ${plural(line.extraLineCount, "more line")}` : "";
  return `${line.name} ${line.text}${more}`;
};

const readLineHint = (line: ToolRunCallLine): string => {
  if (line.kind === "command") return "Shows the command and its output.";
  return line.changes ? "Shows the changes." : "Shows the call.";
};

/** The name of the tool and the first line of a command. A call that did not run shows dim. */
function CommandLineText({ line }: { line: CommandLine }): ReactElement {
  const { name, text, isPreparing, isMuted, extraLineCount } = line;
  const { desktop } = useAppTheme();
  return (
    <View style={styles.commandLine}>
      <Text style={[styles.toolName, { color: desktop.mutedForeground }]}>{name}</Text>
      <SwapIn value={readLineTextState(line)} style={styles.lineSummary}>
        <Text
          numberOfLines={1}
          style={[
            styles.command,
            { color: isMuted || isPreparing ? desktop.mutedForeground : desktop.foreground },
          ]}
        >
          {text}
        </Text>
        {extraLineCount > 0 ? (
          <Text style={[styles.extraLines, { color: desktop.mutedForeground }]}>
            +{plural(extraLineCount, "line")}
          </Text>
        ) : null}
      </SwapIn>
    </View>
  );
}

/**
 * The tool name and the summary of a call: the path or the pattern of a file lookup, which shows
 * in the font of code, the query of a web search, or the input of a tool call.
 */
function ToolCallLineText({ line }: { line: CallLine }): ReactElement {
  const { name, summary, isPath, isMuted } = line;
  const { desktop } = useAppTheme();
  return (
    <View style={styles.commandLine}>
      <Text style={[styles.toolName, { color: desktop.mutedForeground }]}>{name}</Text>
      <SwapIn value={readLineTextState(line)} style={styles.lineSummary}>
        <Text
          numberOfLines={1}
          ellipsizeMode={isPath ? "middle" : "tail"}
          style={[
            isPath ? styles.command : styles.summary,
            { color: isMuted ? desktop.mutedForeground : desktop.foreground },
          ]}
        >
          {summary}
        </Text>
      </SwapIn>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  run: { paddingVertical: 2 },
  // The tool line padding, then the 14-point icon and the gap of the header before the calls.
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: 32,
    paddingHorizontal: theme.space.xs,
  },
  headerTitle: { ...sansWeight("medium"), fontSize: 13, lineHeight: 18, flexShrink: 0 },
  headerMeta: { ...sansWeight("regular"), fontSize: 13, lineHeight: 18, flexShrink: 1 },
  headerStates: { marginLeft: "auto", flexShrink: 0 },
  headerState: { ...sansWeight("regular"), fontSize: 12, lineHeight: 16 },
  earlierBar: { flexDirection: "row", alignItems: "center" },
  earlierShow: { flex: 1, minWidth: 0 },
  earlier: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: 32,
    paddingHorizontal: theme.space.xs,
  },
  earlierLabel: { ...sansWeight("regular"), fontSize: 12.5, lineHeight: 18, flexShrink: 1 },
  nested: {
    marginLeft: theme.space.xs + 6.5,
    paddingLeft: 14 + theme.space.sm - 7.5 - theme.space.xs,
    borderLeftWidth: 1,
  },
  latestCalls: { overflow: "hidden" },
  // The call before the latest calls, which goes out over the top of their window.
  leavingCall: { position: "absolute", left: 0, right: 0, bottom: "100%" },
  line: { minHeight: 32, paddingHorizontal: theme.space.xs, paddingVertical: 7 },
  firstLine: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, minHeight: 18 },
  lineText: { flex: 1, minWidth: 0 },
  // The error starts under the tool name: the 14-point icon and the gap.
  errorLine: { paddingLeft: 14 + theme.space.sm, paddingTop: 2 },
  commandLine: { flexDirection: "row", alignItems: "baseline", gap: theme.space.sm },
  lineSummary: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: theme.space.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  toolName: { ...sansWeight("medium"), fontSize: 12.5, lineHeight: 18, flexShrink: 0 },
  command: { ...monoWeight("regular"), fontSize: 12.5, lineHeight: 18, flexShrink: 1 },
  summary: { ...sansWeight("regular"), fontSize: 13, lineHeight: 18, flexShrink: 1 },
  extraLines: { ...sansWeight("regular"), fontSize: 11.5, lineHeight: 16, flexShrink: 0 },
  errorPreview: { ...sansWeight("regular"), fontSize: 12, lineHeight: 16 },
  cancelled: { ...sansWeight("regular"), fontSize: 11.5, lineHeight: 18, flexShrink: 0 },
  changes: { ...monoWeight("regular"), fontSize: 11.5, lineHeight: 18, flexShrink: 0 },
}));

import { SessionChipRuntimeIcon } from "@/features/session/reference-chip";
import { referenceMenuSectionHeaders } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import {
  sessionDirectoryMenuActivity,
  useSessionChipRuntime,
} from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { memo, type ReactElement, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sessionRoleOf } from "@openducktor/frontend-core/sessions/session-role-icon";
import { SessionRoleGlyph } from "@/features/session/session-role-glyph";
import { useAppTheme } from "@/theme/app-theme-context";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { type AppTheme, touchSlop } from "@/theme/tokens";
import { referenceChipIcon } from "@/features/session/reference-chip-paint";
import { withAlpha } from "@/theme/color-alpha";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useAnnounce } from "@/ui/use-announce";
import { type ComposerSuggestion, type ComposerTrigger, suggestionText } from "./composer-segments";
import type { ComposerSuggestions } from "./use-composer-suggestions";
import type { RowFrame } from "./suggestion-list-scroll";
import { useActiveRowInView } from "./use-active-row-in-view";
import { pullRequestPaint } from "@/features/tasks/presentation/task-badge-paint";
import { PULL_REQUEST_PICKER_TEXT } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";

/** The desktop menu labels. */
const MENU_LABELS = {
  slash: "Slash commands",
  reference: "References",
  skill: "Skills",
  pull_request: "Pull requests",
} satisfies Record<ComposerTrigger["kind"], string>;

/** The empty state of each menu. A reference menu without subagents names files only. */
const EMPTY_TITLES = {
  slash: "No slash commands found.",
  reference: "No references found.",
  skill: "No skills found.",
  pull_request: "No pull requests found.",
} satisfies Record<ComposerTrigger["kind"], string>;

const LOADING_LABELS = {
  slash: "Loading slash commands…",
  reference: "Searching files",
  skill: "Loading skills",
  pull_request: PULL_REQUEST_PICKER_TEXT.loading,
} satisfies Record<ComposerTrigger["kind"], string>;

/**
 * The icon of a row: the chip icon of the suggestion. A Slash Command chip has no icon, so its
 * row shows the desktop terminal icon. A pull request row shows the icon of its state.
 */
const iconFor = (suggestion: ComposerSuggestion): IconName => {
  if (suggestion.kind === "pull_request") return pullRequestPaint(suggestion.pullRequest).icon;
  if (suggestion.kind === "session")
    return referenceChipIcon("session_chat", "default") ?? "message-square";
  return (
    referenceChipIcon(
      suggestion.kind,
      suggestion.kind === "file" ? suggestion.file.kind : "default",
    ) ?? "terminal"
  );
};

/** Relative activity timestamp for a session row, matching desktop's right-aligned meta. */
const sessionActivity = (suggestion: ComposerSuggestion, now: number): string | null =>
  suggestion.kind === "session" ? sessionDirectoryMenuActivity(suggestion.entry, now) : null;

const referenceSectionHeaders = (
  trigger: ComposerTrigger,
  items: readonly ComposerSuggestion[],
): ReadonlyMap<number, string> => {
  if (trigger.kind !== "reference") return new Map();
  const referenceItems = items.filter(
    (item): item is Extract<ComposerSuggestion, { kind: "session" | "subagent" | "file" }> =>
      item.kind === "session" || item.kind === "subagent" || item.kind === "file",
  );
  return referenceItems.length === items.length
    ? referenceMenuSectionHeaders(referenceItems)
    : new Map();
};

/**
 * The colors of the round icon tile of a row: muted for commands and files, the purple family
 * for skills, the teal family for subagents, and the indigo family of the session chips for
 * sessions. The mobile palette has no purple or teal family,
 * so the tiles use violet and cyan, as the reference chips.
 */
const tileColors = (theme: AppTheme, suggestion: ComposerSuggestion) => {
  const { palette, desktop } = theme;
  const dark = theme.scheme === "dark";
  switch (suggestion.kind) {
    case "skill":
      return {
        backgroundColor: dark ? withAlpha(palette.violet950, 0.5) : palette.violet100,
        color: dark ? palette.violet200 : palette.violet700,
      };
    case "subagent":
      return {
        backgroundColor: dark ? withAlpha(palette.cyan950, 0.5) : palette.cyan100,
        color: dark ? palette.cyan200 : palette.cyan700,
      };
    case "pull_request":
      return {
        backgroundColor: dark ? withAlpha(palette.emerald950, 0.5) : palette.emerald100,
        color: dark ? palette.emerald200 : palette.emerald700,
      };
    case "session":
      return {
        backgroundColor: dark ? withAlpha(palette.indigo950, 0.5) : palette.indigo100,
        color: dark ? palette.indigo200 : palette.indigo700,
      };
    case "slash_command":
    case "file":
      return { backgroundColor: desktop.muted, color: desktop.mutedForeground };
  }
};

/**
 * The desktop composer menu for the trigger that the user typed: a card above the field with the
 * menu name and the position of the highlighted row, its loading, failure, and empty states, and
 * one row for each suggestion. Hardware Up and Down move the highlight, and Enter and Tab insert
 * the highlighted row.
 */
export function ComposerSuggestionList({
  trigger,
  suggestions,
  activeIndex,
  supportsSubagentReferences,
  onPick,
}: {
  trigger: ComposerTrigger;
  suggestions: ComposerSuggestions;
  /** The highlighted row, which hardware Enter and Tab insert. */
  activeIndex: number;
  /** The empty state of the reference menu names subagents only when the runtime offers them. */
  supportsSubagentReferences: boolean;
  onPick: (suggestion: ComposerSuggestion) => void;
}): ReactElement {
  const theme = useAppTheme();
  const { items, isLoading, error, retry, notice } = suggestions;
  const { scrollRef, onListLayout, onScroll, onRowLayout } = useActiveRowInView(activeIndex);
  useAnnounce(error);
  const label = MENU_LABELS[trigger.kind];
  const sectionHeaders = referenceSectionHeaders(trigger, items);
  const emptyTitle =
    trigger.kind === "reference" && !supportsSubagentReferences
      ? "No files found."
      : EMPTY_TITLES[trigger.kind];
  return (
    <View style={styles.panel} accessibilityLabel={label}>
      <View style={styles.header}>
        {/* A read shows in the header, so the rows never move while it runs. */}
        <View style={styles.headerTitle}>
          <Text variant="footnote" weight="medium" style={styles.muted}>
            {label}
          </Text>
          {isLoading ? (
            <View
              style={styles.headerLoading}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={LOADING_LABELS[trigger.kind]}
            >
              <LoaderSpinner size={12} color={theme.desktop.mutedForeground} />
              <Text variant="footnote" numberOfLines={1} style={[styles.muted, styles.shrink]}>
                {LOADING_LABELS[trigger.kind]}
              </Text>
            </View>
          ) : null}
        </View>
        {items.length > 0 ? (
          <Text variant="footnote" tabular style={styles.muted}>
            {`${activeIndex + 1} / ${items.length}`}
          </Text>
        ) : null}
      </View>
      {error ? (
        <View style={[styles.feedback, styles.between]} accessibilityLiveRegion="polite">
          <Text variant="callout" selectable style={[styles.error, styles.grow]}>
            {error}
          </Text>
          {retry ? (
            <Touchable
              feedback="scale"
              onPress={retry}
              radius={theme.radius.md}
              hitSlop={touchSlop(28)}
              accessibilityRole="button"
              accessibilityLabel="Retry"
              style={styles.retry}
            >
              <Text variant="footnote" weight="medium">
                Retry
              </Text>
            </Touchable>
          ) : null}
        </View>
      ) : null}
      {notice ? <SuggestionNotice text={notice} /> : null}
      {!isLoading && !error && !notice && items.length === 0 ? (
        <View style={styles.empty} accessibilityRole="text">
          <View style={styles.emptyTile}>
            <Icon name="search" size={16} colorValue={theme.desktop.mutedForeground} />
          </View>
          <View style={styles.grow}>
            <Text variant="callout" weight="medium">
              {emptyTitle}
            </Text>
            <Text variant="footnote" style={styles.muted}>
              Try a different name or clear your search.
            </Text>
          </View>
        </View>
      ) : null}
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="always"
        style={styles.list}
        onLayout={onListLayout}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        {/* The list shows at most 30 suggestions. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {items.map((item, index) => {
          const sectionLabel = sectionHeaders.get(index);
          return (
            <SuggestionListRow key={item.id} index={index} onRowLayout={onRowLayout}>
              {sectionLabel ? (
                <View style={[styles.sectionHeader, index > 0 ? styles.sectionHeaderBorder : null]}>
                  <Text variant="caption2" overline style={styles.muted}>
                    {sectionLabel}
                  </Text>
                </View>
              ) : null}
              <SuggestionRow suggestion={item} isActive={index === activeIndex} onPick={onPick} />
            </SuggestionListRow>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** One row with its place in the list, so the list can scroll the highlighted row into view. */
function SuggestionListRow({
  index,
  onRowLayout,
  children,
}: {
  index: number;
  onRowLayout: (index: number, frame: RowFrame) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <View
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        onRowLayout(index, { top: y, height });
      }}
    >
      {children}
    </View>
  );
}

/** A note of the list that is no failure, such as a pull request search without a match. */
function SuggestionNotice({ text }: { text: string }): ReactElement {
  return (
    <View style={styles.feedback} accessibilityLiveRegion="polite">
      <Text variant="callout" style={[styles.muted, styles.grow]}>
        {text}
      </Text>
    </View>
  );
}

function SuggestionTile({
  suggestion,
  runtime,
  tile,
  singleLine,
}: {
  suggestion: ComposerSuggestion;
  runtime: ReturnType<typeof useSessionChipRuntime>;
  tile: ReturnType<typeof tileColors>;
  singleLine: boolean;
}): ReactElement {
  return (
    <View
      style={[
        styles.tile,
        singleLine ? null : styles.tileOffset,
        { backgroundColor: tile.backgroundColor },
      ]}
    >
      {runtime ? (
        <SessionChipRuntimeIcon runtime={runtime} size={14} />
      ) : suggestion.kind === "session" && suggestion.entry.kind === "task" ? (
        <SessionRoleGlyph
          role={sessionRoleOf(suggestion.entry.address)}
          size={14}
          color={tile.color}
        />
      ) : (
        <Icon name={iconFor(suggestion)} size={14} colorValue={tile.color} />
      )}
    </View>
  );
}

const isReferenceSuggestion = (suggestion: ComposerSuggestion): boolean =>
  suggestion.kind === "session" || suggestion.kind === "subagent" || suggestion.kind === "file";

const SuggestionRow = memo(function SuggestionRow({
  suggestion,
  isActive,
  onPick,
}: {
  suggestion: ComposerSuggestion;
  isActive: boolean;
  onPick: (suggestion: ComposerSuggestion) => void;
}): ReactElement {
  const theme = useAppTheme();
  const { title, subtitle, description, source, accessibilityLabel } = suggestionText(suggestion);
  const activity = useMinuteClockLabel((now) => sessionActivity(suggestion, now));
  const tile = tileColors(theme, suggestion);
  const runtime = useSessionChipRuntime(suggestion.kind === "session" ? suggestion.entry : null);
  const singleLine = subtitle === null && description === null;
  const showChevron = !isReferenceSuggestion(suggestion);
  return (
    <Touchable
      feedback="highlight"
      onPress={() => onPick(suggestion)}
      accessibilityRole="button"
      accessibilityLabel={runtime ? `${accessibilityLabel}, ${runtime.label}` : accessibilityLabel}
      accessibilityHint={isActive ? "Inserts it. Enter on a keyboard picks it too." : "Inserts it."}
      accessibilityState={{ selected: isActive }}
      // The pressed highlight replaces the background of the row, so the active row keeps its
      // highlight on the touch area.
      containerStyle={isActive ? styles.activeRow : undefined}
      style={[styles.row, singleLine ? styles.rowCentered : null]}
    >
      <SuggestionTile
        suggestion={suggestion}
        runtime={runtime}
        tile={tile}
        singleLine={singleLine}
      />
      <View style={styles.grow}>
        <View style={styles.titleLine}>
          <Text variant="callout" weight="medium" numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          {source ? (
            <View style={styles.source}>
              <Text variant="caption2" overline numberOfLines={1} style={styles.sourceText}>
                {source}
              </Text>
            </View>
          ) : null}
          {activity ? (
            <Text variant="caption1" tabular style={[styles.muted, styles.activity]}>
              {activity}
            </Text>
          ) : null}
        </View>
        {subtitle ? (
          <Text
            variant="footnote"
            numberOfLines={1}
            ellipsizeMode={suggestion.kind === "file" ? "middle" : "tail"}
            style={styles.muted}
          >
            {subtitle}
          </Text>
        ) : null}
        {description ? (
          <Text variant="footnote" numberOfLines={2} style={styles.muted}>
            {description}
          </Text>
        ) : null}
      </View>
      {showChevron ? (
        <Icon name="chevron-right" size={16} colorValue={theme.desktop.mutedForeground} />
      ) : null}
    </Touchable>
  );
});

const styles = StyleSheet.create((theme) => ({
  // The desktop menu: `rounded-xl border bg-popover shadow-lg`. The panel and its list give up
  // height when the screen has no room, so the composer field stays above the keyboard.
  panel: {
    flexShrink: 1,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.popover,
    boxShadow: theme.shadows.overlay,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.desktop.border,
  },
  headerTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  headerLoading: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  muted: { color: theme.desktop.mutedForeground },
  feedback: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.desktop.border,
  },
  between: { justifyContent: "space-between" },
  error: { color: theme.desktop.destructive },
  retry: {
    minHeight: 28,
    paddingHorizontal: theme.space.sm,
    justifyContent: "center",
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.input,
    backgroundColor: theme.desktop.raised,
  },
  empty: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.xl,
  },
  emptyTile: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.desktop.muted,
  },
  // The desktop list is at most 16rem high.
  list: { flexShrink: 1, maxHeight: 256 },
  sectionHeader: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.sm,
    paddingBottom: theme.space.xs,
  },
  sectionHeaderBorder: {
    marginTop: theme.space.xs,
    borderTopWidth: 1,
    borderTopColor: theme.desktop.border,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.space.md,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
  },
  rowCentered: { alignItems: "center" },
  activeRow: { backgroundColor: theme.desktop.selectedSurface },
  tile: {
    width: 28,
    height: 28,
    borderRadius: theme.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  tileOffset: { marginTop: 2 },
  grow: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  title: { flexShrink: 1, color: theme.desktop.foreground },
  activity: { marginLeft: "auto" },
  source: {
    paddingHorizontal: theme.space.sm,
    paddingVertical: 2,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.desktop.muted,
  },
  sourceText: { fontSize: 10, lineHeight: 12, color: theme.desktop.mutedForeground },
}));

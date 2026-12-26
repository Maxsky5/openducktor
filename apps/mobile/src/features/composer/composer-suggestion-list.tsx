import { referenceMenuSectionHeaders } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { PULL_REQUEST_PICKER_TEXT } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { type ReactElement, useRef } from "react";
import { useWindowDimensions, View } from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { touchSlop } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useAnnounce } from "@/ui/use-announce";
import { COMPOSER_LARGE_TYPE_THRESHOLD } from "./composer-presentation";
import {
  type ComposerSuggestion,
  type ComposerTrigger,
  isReferenceSuggestion,
} from "./composer-segments";
import { ComposerSuggestionRow } from "./composer-suggestion-row";
import { useActiveRowInView } from "./use-active-row-in-view";
import type { ComposerSuggestions } from "./use-composer-suggestions";
import { useKeptListHeight } from "./use-kept-list-height";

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
  reference: "Searching references",
  skill: "Loading skills",
  pull_request: PULL_REQUEST_PICKER_TEXT.loading,
} satisfies Record<ComposerTrigger["kind"], string>;

export const MIN_SUGGESTION_HEIGHT = 144;

/**
 * Keeps an enclosing form scroll view from treating a tap in the list as a keyboard dismissal. On
 * Android, the view that takes the touch gets each move, so a view around the list's scroll view
 * must not take it. Otherwise the list cannot scroll.
 */
const takeTouch = () => true;

function SuggestionHeader({
  kind,
  inline,
  suggestions,
  activeIndex,
  showError,
}: {
  kind: ComposerTrigger["kind"];
  inline: boolean;
  suggestions: ComposerSuggestions;
  activeIndex: number;
  showError: () => void;
}): ReactElement | null {
  const theme = useAppTheme();
  const { items, isLoading, error } = suggestions;
  if (inline && !items.length && !isLoading) return null;
  const partial = error && items.length > 0;
  const loadingLabel = LOADING_LABELS[kind];
  const divider = inline ? "/" : " / ";
  return (
    <View
      style={inline ? styles.inlineHeader : styles.header}
      onStartShouldSetResponder={takeTouch}
    >
      {/* A read shows in the header, so the rows never move while it runs. */}
      <View style={styles.headerTitle}>
        {partial ? (
          <Touchable
            feedback="opacity"
            onPress={showError}
            hitSlop={touchSlop(20)}
            accessibilityRole="button"
            accessibilityLabel="Partial results"
            accessibilityHint="Shows the search error after the matches."
            style={styles.partial}
          >
            <Icon name="triangle-alert" size={14} colorValue={theme.desktop.destructive} />
            {!inline && (
              <Text variant="footnote" weight="medium" style={[styles.error, styles.link]}>
                Partial results
              </Text>
            )}
          </Touchable>
        ) : !inline ? (
          <Text variant="footnote" weight="medium" style={styles.muted}>
            {MENU_LABELS[kind]}
          </Text>
        ) : null}
        {isLoading ? (
          <View
            style={styles.headerLoading}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={loadingLabel}
          >
            <LoaderSpinner size={12} color={theme.desktop.mutedForeground} />
            {!inline && (
              <Text variant="footnote" numberOfLines={1} style={[styles.muted, styles.shrink]}>
                {loadingLabel}
              </Text>
            )}
          </View>
        ) : null}
      </View>
      {items.length > 0 ? (
        <Text variant="footnote" tabular numberOfLines={1} style={styles.muted}>
          {`${activeIndex + 1}${divider}${items.length}`}
        </Text>
      ) : null}
    </View>
  );
}

/** Arrow keys move the highlight. Enter and Tab pick the highlighted row. */
export function ComposerSuggestionList({
  trigger,
  suggestions,
  activeIndex,
  supportsSubagentReferences,
  onPick,
  inline = false,
}: {
  trigger: ComposerTrigger;
  inline?: boolean;
  suggestions: ComposerSuggestions;
  /** The highlighted row, which hardware Enter and Tab insert. */
  activeIndex: number;
  /** The empty state of the reference menu names subagents only when the runtime offers them. */
  supportsSubagentReferences: boolean;
  onPick: (suggestion: ComposerSuggestion) => void;
}): ReactElement {
  const theme = useAppTheme();
  const { items, error, retry } = suggestions;
  const { height, fontScale } = useWindowDimensions();
  const rowLayout = !inline
    ? "stacked"
    : fontScale > COMPOSER_LARGE_TYPE_THRESHOLD
      ? "inline-large"
      : "inline";
  const keyboardHeight = useKeyboardState((state) => state.height);
  // Forms and portrait composers stack suggestions above the field.
  const maxHeight = Math.max(MIN_SUGGESTION_HEIGHT, Math.round((height - keyboardHeight) / 3));
  const errorTop = useRef(0);
  const { scrollRef, onListLayout, onScroll, onRowLayout, showActiveRow } = useActiveRowInView(
    items.length ? activeIndex : null,
    trigger.query,
  );
  const { keptHeight, onListHeight } = useKeptListHeight({
    menu: JSON.stringify([trigger.kind, trigger.query]),
    rowCount: items.length,
    loadsLateRows: suggestions.loadsLateRows,
  });
  useAnnounce(error);
  const sectionHeaders =
    trigger.kind === "reference" && items.every(isReferenceSuggestion)
      ? referenceMenuSectionHeaders(items)
      : null;
  return (
    <View
      style={[styles.panel, inline ? styles.inlinePanel : { maxHeight }]}
      accessibilityLabel={MENU_LABELS[trigger.kind]}
    >
      <SuggestionHeader
        kind={trigger.kind}
        inline={inline}
        suggestions={suggestions}
        activeIndex={activeIndex}
        showError={() => scrollRef.current?.scrollTo({ y: errorTop.current, animated: false })}
      />
      <ScrollView
        ref={scrollRef}
        nestedScrollEnabled
        keyboardShouldPersistTaps="always"
        style={[
          styles.list,
          inline && styles.grow,
          !inline && keptHeight !== null && { height: keptHeight },
        ]}
        onLayout={(event) => {
          onListLayout(event);
          onListHeight(event.nativeEvent.layout.height);
        }}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <View onStartShouldSetResponder={takeTouch}>
          <SuggestionNotice
            suggestions={suggestions}
            trigger={trigger}
            supportsSubagentReferences={supportsSubagentReferences}
          />
          {/* The list shows at most 30 suggestions. */}
          {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
          {items.map((item, index) => (
            <ComposerSuggestionRow
              key={item.id}
              index={index}
              onRowLayout={onRowLayout}
              suggestion={item}
              layout={rowLayout}
              sectionLabel={sectionHeaders?.get(index)}
              isActive={index === activeIndex}
              onPick={onPick}
            />
          ))}
          {/* A late profile error must not move any of the selectable rows. */}
          {error ? (
            <View
              style={[styles.feedback, styles.errorRow, items.length > 0 && styles.errorDivider]}
              accessibilityLiveRegion="polite"
              onLayout={(event) => {
                errorTop.current = event.nativeEvent.layout.y;
              }}
            >
              <Text variant="callout" selectable style={[styles.error, styles.grow]}>
                {error}
              </Text>
              {retry ? (
                <Touchable
                  feedback="scale"
                  onPress={() => {
                    showActiveRow();
                    retry();
                  }}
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
        </View>
      </ScrollView>
    </View>
  );
}

function SuggestionNotice({
  suggestions: { notice, isLoading, error, items },
  trigger,
  supportsSubagentReferences,
}: {
  suggestions: ComposerSuggestions;
  trigger: ComposerTrigger;
  supportsSubagentReferences: boolean;
}): ReactElement | null {
  const theme = useAppTheme();
  if (notice) {
    return (
      <View style={[styles.feedback, styles.notice]} accessibilityLiveRegion="polite">
        <Text variant="callout" style={[styles.muted, styles.grow]}>
          {notice}
        </Text>
      </View>
    );
  }
  if (isLoading || error || items.length) return null;
  const emptyTitle =
    trigger.kind === "reference" && !trigger.query && !supportsSubagentReferences
      ? "No files found."
      : EMPTY_TITLES[trigger.kind];
  return (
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
  );
}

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
  inlinePanel: { width: "38%", height: theme.touchTarget + 2, flexDirection: "row" },
  inlineHeader: {
    minWidth: theme.touchTarget,
    paddingHorizontal: theme.space.xs,
    alignItems: "center",
    justifyContent: "center",
    borderRightWidth: 1,
    borderRightColor: theme.desktop.border,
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
  partial: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
  link: { textDecorationLine: "underline" },
  shrink: { flexShrink: 1 },
  muted: { color: theme.desktop.mutedForeground },
  feedback: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
  },
  notice: { borderBottomWidth: 1, borderBottomColor: theme.desktop.border },
  errorRow: { justifyContent: "space-between", alignItems: "flex-start" },
  errorDivider: { borderTopWidth: 1, borderTopColor: theme.desktop.border },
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
  list: { flexShrink: 1, maxHeight: 256 },
  grow: { flex: 1, minWidth: 0 },
}));

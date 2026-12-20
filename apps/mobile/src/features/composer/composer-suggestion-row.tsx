import { SessionChipRuntimeIcon } from "@/features/session/reference-chip";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import { sessionDirectoryMenuActivity } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { memo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sessionRoleOf } from "@openducktor/frontend-core/sessions/session-role-icon";
import { SessionRoleGlyph } from "@/features/session/session-role-glyph";
import { useAppTheme } from "@/theme/app-theme-context";
import type { AppTheme } from "@/theme/tokens";
import { referenceChipIcon } from "@/features/session/reference-chip-paint";
import { withAlpha } from "@/theme/color-alpha";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { pullRequestPaint } from "@/features/tasks/presentation/task-badge-paint";
import {
  type ComposerSuggestion,
  type SuggestionText,
  isReferenceSuggestion,
  suggestionText,
} from "./composer-segments";
import type { RowFrame } from "./suggestion-list-scroll";

type RowLayout = "stacked" | "inline" | "inline-large";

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
    case "model":
    case "slash_command":
    case "file":
      return { backgroundColor: desktop.muted, color: desktop.mutedForeground };
  }
};

function SuggestionIcon({
  suggestion,
  color,
}: {
  suggestion: ComposerSuggestion;
  color: string;
}): ReactElement {
  if (suggestion.kind === "model")
    return (
      <SessionChipRuntimeIcon
        runtime={{ kind: suggestion.target.runtimeKind, label: suggestion.harness }}
        size={14}
      />
    );
  if (
    suggestion.kind === "session" &&
    suggestion.entry.kind === "task" &&
    !suggestion.entry.sideChat
  )
    return (
      <SessionRoleGlyph role={sessionRoleOf(suggestion.entry.address)} size={14} color={color} />
    );
  return <Icon name={iconFor(suggestion)} size={14} colorValue={color} />;
}

function SessionActivity({ entry }: { entry: SessionDirectoryEntry }): ReactElement | null {
  const activity = useMinuteClockLabel((now) => sessionDirectoryMenuActivity(entry, now));
  return activity ? (
    <Text variant="caption1" tabular style={[styles.muted, styles.activity]}>
      {activity}
    </Text>
  ) : null;
}

type SuggestionLabelProps = {
  suggestion: ComposerSuggestion;
  layout: RowLayout;
  text: SuggestionText;
};

function SuggestionTitle({ suggestion, layout, text }: SuggestionLabelProps): ReactElement {
  const { title, source } = text;
  const inlineId = layout === "inline" && suggestion.kind === "model" ? text.description : null;
  // A separate badge can leave no room for the name in a narrow row.
  const suffix = layout === "stacked" ? null : (source ?? inlineId);
  return (
    <View style={[styles.titleLine, layout === "inline-large" && styles.largeTitle]}>
      <Text variant="callout" weight="medium" numberOfLines={1} style={styles.title}>
        {title}
        {suffix && <Text variant="caption1" style={styles.muted}>{`  ${suffix}`}</Text>}
      </Text>
      {source && layout === "stacked" ? (
        <View style={styles.source}>
          <Text variant="caption2" overline numberOfLines={1} style={styles.sourceText}>
            {source}
          </Text>
        </View>
      ) : null}
      {suggestion.kind === "session" ? <SessionActivity entry={suggestion.entry} /> : null}
    </View>
  );
}

function SuggestionLabel(props: SuggestionLabelProps): ReactElement {
  const { suggestion, layout, text } = props;
  const inline = layout === "inline";
  const subtitle = inline ? (text.subtitle ?? text.description) : text.subtitle;
  return (
    <View style={styles.grow}>
      <SuggestionTitle {...props} />
      {subtitle ? (
        <Text
          variant="footnote"
          numberOfLines={suggestion.kind === "model" ? 0 : 1}
          ellipsizeMode={suggestion.kind === "file" ? "middle" : "tail"}
          style={styles.muted}
        >
          {subtitle}
        </Text>
      ) : null}
      {text.description && !inline ? (
        <Text variant="footnote" numberOfLines={2} style={styles.muted}>
          {text.description}
        </Text>
      ) : null}
    </View>
  );
}

type OptionProps = {
  suggestion: ComposerSuggestion;
  layout: RowLayout;
  isActive: boolean;
  onPick: (suggestion: ComposerSuggestion) => void;
};

function SuggestionOption({ suggestion, layout, isActive, onPick }: OptionProps): ReactElement {
  const text = suggestionText(suggestion);
  const singleLine = text.subtitle === null && text.description === null;
  const theme = useAppTheme();
  const tile = tileColors(theme, suggestion);
  const { accessibilityLabel } = text;
  return (
    <Touchable
      feedback="highlight"
      onPress={() => onPick(suggestion)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={isActive ? "Inserts it. Enter on a keyboard picks it too." : "Inserts it."}
      accessibilityState={{ selected: isActive }}
      // The pressed highlight replaces the background of the row, so the active row keeps its
      // highlight on the touch area.
      containerStyle={isActive ? styles.activeRow : null}
      style={[
        styles.row,
        layout !== "stacked" && styles.inlineRow,
        singleLine && styles.rowCentered,
      ]}
    >
      <View
        style={[
          styles.tile,
          !singleLine && styles.tileOffset,
          { backgroundColor: tile.backgroundColor },
        ]}
      >
        <SuggestionIcon suggestion={suggestion} color={tile.color} />
      </View>
      <SuggestionLabel suggestion={suggestion} layout={layout} text={text} />
      {layout === "stacked" && !isReferenceSuggestion(suggestion) ? (
        <Icon name="chevron-right" size={16} colorValue={theme.desktop.mutedForeground} />
      ) : null}
    </Touchable>
  );
}

export const ComposerSuggestionRow = memo(function ComposerSuggestionRow({
  index,
  onRowLayout,
  sectionLabel,
  ...props
}: OptionProps & {
  index: number;
  sectionLabel: string | undefined;
  onRowLayout: (index: number, frame: RowFrame) => void;
}): ReactElement {
  return (
    <View
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        onRowLayout(index, { top: y, height });
      }}
    >
      {sectionLabel ? (
        <View style={[styles.sectionHeader, index > 0 && styles.sectionHeaderBorder]}>
          <Text variant="caption2" overline style={styles.muted}>
            {sectionLabel}
          </Text>
        </View>
      ) : null}
      <SuggestionOption {...props} />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  inlineRow: {
    paddingVertical: theme.space.xs,
    paddingHorizontal: theme.space.sm,
    gap: theme.space.sm,
  },
  largeTitle: { minHeight: theme.touchTarget - theme.space.xs },
  muted: { color: theme.desktop.mutedForeground },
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
  activity: { marginLeft: "auto" },
  rowCentered: { alignItems: "center" },
  tileOffset: { marginTop: 2 },
  activeRow: { backgroundColor: theme.desktop.selectedSurface },
  tile: {
    width: 28,
    height: 28,
    borderRadius: theme.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  grow: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  title: { flexShrink: 1, color: theme.desktop.foreground },
  source: {
    paddingHorizontal: theme.space.sm,
    paddingVertical: 2,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.desktop.muted,
  },
  sourceText: { fontSize: 10, lineHeight: 12, color: theme.desktop.mutedForeground },
}));

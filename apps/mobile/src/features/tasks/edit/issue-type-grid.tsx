import { type WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";
import type { IssueTypeChoice } from "@openducktor/frontend-core/tasks/create/task-composer-types";
import { memo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import type { AppTheme } from "@/theme/tokens";
import { ActionMenu } from "@/ui/action-menu";
import { haptics } from "@/ui/haptics";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { ToolbarButton } from "./form-parts";

type IssueTypePaint = {
  icon: IconName;
  /** The card of the type in the type step. */
  card: { background: string; border: string };
  /** The icon tile. */
  tile: { background: string; foreground: string };
  /** The check circle of the selected card. */
  indicator: { background: string; border: string; foreground: string };
};

const issueTypeIcon = (issueType: string | undefined): IconName => {
  switch (issueType) {
    case "feature":
      return "sparkles";
    case "bug":
      return "bug";
    default:
      return "list-todo";
  }
};

/** The desktop task composer colors and icons of each issue type. */
const issueTypePaint = (theme: AppTheme, issueType: string | undefined): IssueTypePaint => {
  const d = theme.desktop;
  const icon = issueTypeIcon(issueType);
  switch (issueType) {
    case "feature":
      return {
        icon,
        card: { background: d.infoSurface, border: d.infoBorder },
        tile: { background: d.infoSurface, foreground: d.infoMuted },
        indicator: { background: d.infoSurface, border: d.infoBorder, foreground: d.infoMuted },
      };
    case "bug":
      return {
        icon,
        card: { background: d.destructiveSurface, border: d.destructiveBorder },
        tile: { background: d.destructiveSurface, foreground: d.destructiveMuted },
        indicator: {
          background: d.destructiveSurface,
          border: d.destructiveBorder,
          foreground: d.destructiveMuted,
        },
      };
    default:
      return {
        icon,
        card: { background: withAlpha(d.muted, 0.8), border: d.input },
        tile: { background: d.secondary, foreground: d.foreground },
        indicator: { background: d.secondary, border: d.input, foreground: d.foreground },
      };
  }
};

/** The 36-point icon tile of an issue type, as the desktop composer. */
function IssueTypeIconTile({ issueType }: { issueType?: string | undefined }): ReactElement {
  const theme = useAppTheme();
  const paint = issueTypePaint(theme, issueType);
  return (
    // Keep the native view: the fill is transparent in Dark, and Android drops the radius of a view
    // that Fabric creates later for a new fill.
    <View collapsable={false} style={[styles.tile, { backgroundColor: paint.tile.background }]}>
      <Icon name={paint.icon} size={17} colorValue={paint.tile.foreground} />
    </View>
  );
}

/**
 * The type step of New Task, as the desktop issue type grid: one card per type in its color, with
 * the icon, the name, the description, and a check circle. A type that cannot be created yet
 * stays visible and dimmed with its reason.
 */
export const IssueTypeGrid = memo(function IssueTypeGrid({
  selected,
  choices,
  disabled,
  onSelect,
}: {
  selected: IssueType | null;
  choices: readonly IssueTypeChoice[];
  disabled: boolean;
  onSelect: (issueType: IssueType) => void;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel="Issue type">
      {choices.map((choice) => {
        const isSelected = selected === choice.value;
        const unavailable = choice.disabled === true && !isSelected;
        const paint = issueTypePaint(theme, choice.icon);
        const description =
          unavailable && choice.disabledText ? choice.disabledText : choice.description;
        return (
          <Touchable
            key={choice.value}
            feedback="scale"
            onPress={() => {
              haptics.selection();
              onSelect(choice.value);
            }}
            disabled={disabled || unavailable}
            radius={theme.radius.xl}
            accessibilityRole="radio"
            accessibilityLabel={`${choice.label}. ${description}`}
            accessibilityState={{ checked: isSelected }}
            style={[
              styles.card,
              { backgroundColor: paint.card.background, borderColor: paint.card.border },
            ]}
          >
            <View style={styles.cardTop}>
              <IssueTypeIconTile issueType={choice.icon} />
              {unavailable ? null : (
                <View
                  style={[
                    styles.indicator,
                    isSelected
                      ? {
                          backgroundColor: paint.indicator.background,
                          borderColor: paint.indicator.border,
                        }
                      : styles.indicatorEmpty,
                  ]}
                >
                  {isSelected ? (
                    <Icon name="check" size={14} colorValue={paint.indicator.foreground} />
                  ) : null}
                </View>
              )}
            </View>
            <View style={styles.cardText}>
              <Text variant="title3">{choice.label}</Text>
              <Text variant="callout" tone="tertiary">
                {description}
              </Text>
            </View>
          </Touchable>
        );
      })}
    </View>
  );
});

/**
 * The chosen issue type at the top of the details step, as the desktop details form: the icon
 * tile, the name, and Change when the type can change on one row, then the type guidance.
 */
export function IssueTypeSummary({
  choice,
  choices,
  onChange = null,
  onSelect = null,
  disabled,
}: {
  choice: IssueTypeChoice;
  /** The issue types of the task workflow when Edit Task lets an open task change its type. */
  choices?: readonly IssueTypeChoice[] | undefined;
  /** Goes back to the type step in New Task. */
  onChange?: (() => void) | null | undefined;
  /** Picks another issue type of the task workflow in Edit Task while the task is open. */
  onSelect?: ((issueType: IssueType) => void) | null | undefined;
  disabled: boolean;
}): ReactElement {
  const label = choice.label;
  const guidance = choice.guidance ?? choice.description;
  const picker =
    onChange === null && onSelect !== null && choices && choices.length > 1
      ? { choices, onSelect }
      : null;
  const hasChangeControl = onChange !== null || picker !== null;
  return (
    <View
      style={styles.summary}
      accessible={!hasChangeControl}
      accessibilityLabel={`Issue type ${label}. ${guidance}`}
    >
      <View style={styles.summaryHeader}>
        <IssueTypeIconTile issueType={choice.icon} />
        <Text variant="callout" weight="semibold" style={styles.summaryName}>
          {label}
        </Text>
        {onChange ? (
          <ToolbarButton
            label="Change"
            variant="outline"
            disabled={disabled}
            accessibilityLabel={`Change the issue type, now ${label}`}
            onPress={onChange}
          />
        ) : null}
        {picker ? (
          <ActionMenu
            title="Issue type"
            items={picker.choices.map((entry) => ({
              id: entry.value,
              title: entry.label,
              detail: entry.description || undefined,
              icon: issueTypeIcon(entry.icon),
              checked: entry.value === choice.value,
            }))}
            onSelect={picker.onSelect}
            runImmediately
            disabled={disabled}
          >
            <ToolbarButton
              label="Change"
              variant="outline"
              disabled={disabled}
              accessibilityLabel={`Change the issue type, now ${label}`}
            />
          </ActionMenu>
        ) : null}
      </View>
      <Text variant="footnote" tone="tertiary">
        {guidance}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  grid: { gap: theme.space.md },
  card: {
    gap: theme.space.md,
    padding: theme.space.lg,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
  },
  cardTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  cardText: { gap: theme.space.xs },
  tile: {
    width: 36,
    height: 36,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  indicator: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  indicatorEmpty: { borderColor: theme.desktop.input, backgroundColor: theme.desktop.raised },
  // The icon, the name, and Change share one centered row, and the guidance spans the card.
  summary: {
    gap: theme.space.sm,
    padding: theme.space.md,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
  },
  summaryHeader: { flexDirection: "row", alignItems: "center", gap: theme.space.md },
  summaryName: { flex: 1 },
}));

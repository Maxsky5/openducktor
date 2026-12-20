import type { WorkflowTrackStation } from "@openducktor/frontend-core/tasks/create/workflow-track";
import type { CatalogWorkflow, WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { Badge } from "@/ui/badge";
import { RoleIcon } from "@/ui/brand-icons";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { workflowOptions } from "./workflow-picker-model";

/** The mark of one station of the track: a column dot, an agent ring, a user square, or the end check. */
function StationMark({ station }: { station: WorkflowTrackStation }): ReactElement {
  const theme = useAppTheme();
  switch (station.kind) {
    case "column":
      return (
        <View style={styles.markSlot}>
          <View style={styles.columnDot} />
        </View>
      );
    case "agent":
      return (
        <View style={[styles.markSlot, styles.agentMark]}>
          <RoleIcon
            hint={station.roleIcon ?? undefined}
            size={13}
            color={theme.desktop.foreground}
          />
        </View>
      );
    case "person":
      return (
        <View style={[styles.markSlot, styles.personMark]}>
          <Icon name="user" size={13} colorValue={theme.desktop.foreground} />
        </View>
      );
    case "approval":
      return (
        <View style={[styles.markSlot, styles.personMark]}>
          <Icon name="user-check" size={13} colorValue={theme.desktop.foreground} />
        </View>
      );
    case "end":
      return (
        <View style={[styles.markSlot, styles.endMark]}>
          <Icon name="check" size={14} colorValue={theme.desktop.mutedForeground} />
        </View>
      );
  }
}

/** The path of a new task through a workflow, as the desktop workflow track. */
function TrackPreview({ stations }: { stations: readonly WorkflowTrackStation[] }): ReactElement {
  const inset = `${50 / stations.length}%`;
  return (
    <View
      style={styles.track}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.trackLine, { left: inset, right: inset }]} />
      {stations.map((station) => (
        <View key={station.key} style={styles.station}>
          <StationMark station={station} />
          <Text
            variant="caption2"
            tone="tertiary"
            weight="medium"
            numberOfLines={1}
            style={styles.stationLabel}
          >
            {station.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The workflow step of New task, as the desktop workflow picker: one radio card per workflow
 * that takes the picked type, with the Default and Repository badges and the path of a new task.
 * A tap picks the workflow and goes on to the details, as a tap on an issue type does.
 */
export const WorkflowPicker = memo(function WorkflowPicker({
  workflows,
  defaultWorkflowId,
  issueType,
  selectedWorkflowId,
  disabled,
  onSelect,
  onContinue,
}: {
  workflows: readonly CatalogWorkflow[];
  defaultWorkflowId: string | undefined;
  issueType: IssueType;
  selectedWorkflowId: string | undefined;
  disabled: boolean;
  onSelect: (workflowId: string) => void;
  onContinue: () => void;
}): ReactElement {
  const theme = useAppTheme();
  const options = useMemo(
    () => workflowOptions({ workflows, defaultWorkflowId, issueType }),
    [defaultWorkflowId, issueType, workflows],
  );
  return (
    <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Workflows">
      {options.map((option) => {
        const selected = option.id === selectedWorkflowId;
        const badges = [
          option.isDefault ? "Default" : null,
          option.isRepository ? "Repository" : null,
        ]
          .filter((label) => label !== null)
          .join(", ");
        const accessibilityLabel = `${option.label}${badges ? `, ${badges}` : ""}. ${option.pathText}`;
        return (
          <Touchable
            key={option.id}
            feedback="scale"
            onPress={() => {
              haptics.selection();
              onSelect(option.id);
              onContinue();
            }}
            disabled={disabled}
            radius={theme.radius.xl}
            accessibilityRole="radio"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ checked: selected }}
            style={[styles.card, selected && styles.cardSelected]}
          >
            <View style={styles.cardHeader}>
              <View style={[styles.radioMark, selected && styles.radioMarkSelected]}>
                {selected ? <Icon name="check" size={14} color="onTint" /> : null}
              </View>
              <View style={styles.nameRow}>
                <Text variant="headline" style={styles.name}>
                  {option.label}
                </Text>
                {option.isDefault ? <Badge label="Default" /> : null}
                {option.isRepository ? <Badge label="Repository" /> : null}
              </View>
            </View>
            <TrackPreview stations={option.stations} />
          </Touchable>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  list: { gap: theme.space.sm },
  card: {
    gap: theme.space.sm,
    padding: theme.space.md,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.input,
    backgroundColor: theme.desktop.raised,
  },
  cardSelected: { borderColor: theme.colors.tint },
  cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: theme.space.sm },
  radioMark: {
    width: 22,
    height: 22,
    flexShrink: 0,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: withAlpha(theme.desktop.mutedForeground, 0.6),
    alignItems: "center",
    justifyContent: "center",
  },
  radioMarkSelected: {
    borderColor: theme.colors.tint,
    backgroundColor: theme.colors.tintFill,
  },
  nameRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.space.xs,
  },
  name: { flexShrink: 1 },
  track: { position: "relative", flexDirection: "row", alignItems: "flex-start" },
  trackLine: {
    position: "absolute",
    top: 12.5,
    height: 1,
    backgroundColor: withAlpha(theme.desktop.mutedForeground, 0.4),
  },
  station: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 2,
    alignItems: "center",
    gap: theme.space.xs,
  },
  stationLabel: { alignSelf: "stretch", textAlign: "center" },
  markSlot: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  columnDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.desktop.mutedForeground,
  },
  agentMark: {
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: withAlpha(theme.desktop.mutedForeground, 0.6),
    backgroundColor: theme.desktop.raised,
  },
  personMark: {
    borderRadius: theme.radius.xs,
    borderWidth: 1.5,
    borderColor: withAlpha(theme.desktop.foreground, 0.7),
    backgroundColor: theme.desktop.raised,
  },
  endMark: { backgroundColor: theme.desktop.raised },
}));

import type { IssueType } from "@openducktor/contracts";
import { workflowOptions } from "@openducktor/frontend-core/tasks/create/workflow-options";
import type { WorkflowTrackStation } from "@openducktor/frontend-core/tasks/create/workflow-track";
import type { CatalogWorkflow } from "@openducktor/workflows";
import { memo, type ReactElement, useMemo } from "react";
import { View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { Badge } from "@/ui/badge";
import { RoleIcon } from "@/ui/brand-icons";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

/** One station mark: an extra style and the glyph that it shows. */
type StationMarkModel = {
  readonly style?: ViewStyle;
  readonly content: ReactElement;
};

/** The mark of one station of the track: a column dot, an agent ring, a user square, or the end check. */
function StationMark({
  station,
  foreground,
  muted,
}: {
  station: WorkflowTrackStation;
  foreground: string;
  muted: string;
}): ReactElement {
  const mark = stationMark(station, foreground, muted);
  return <View style={[styles.markSlot, mark.style]}>{mark.content}</View>;
}

/** The style and glyph of one station mark, centered in its slot by `StationMark`. */
function stationMark(
  station: WorkflowTrackStation,
  foreground: string,
  muted: string,
): StationMarkModel {
  switch (station.kind) {
    case "column":
      return { content: <View style={styles.columnDot} /> };
    case "agent":
      return {
        style: styles.agentMark,
        content: <RoleIcon hint={station.roleIcon ?? undefined} size={13} color={foreground} />,
      };
    case "person":
      return {
        style: styles.personMark,
        content: <Icon name="user" size={13} colorValue={foreground} />,
      };
    case "approval":
      return {
        style: styles.personMark,
        content: <Icon name="user-check" size={13} colorValue={foreground} />,
      };
    case "end":
      return {
        style: styles.endMark,
        content: <Icon name="check" size={14} colorValue={muted} />,
      };
  }
}

/** The path of a new task through a workflow, as the desktop workflow track. */
function TrackPreview({
  stations,
  foreground,
  muted,
}: {
  stations: readonly WorkflowTrackStation[];
  foreground: string;
  muted: string;
}): ReactElement {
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
          <StationMark station={station} foreground={foreground} muted={muted} />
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
    () =>
      workflowOptions({ workflows, defaultWorkflowId, issueType }).map((option) => {
        const badges = `${option.isDefault ? ", Default" : ""}${option.isRepository ? ", Repository" : ""}`;
        return {
          ...option,
          accessibilityLabel: `${option.workflow.definition.label}${badges}. ${option.track.text}`,
        };
      }),
    [defaultWorkflowId, issueType, workflows],
  );
  return (
    <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Workflows">
      {options.map((option) => {
        const workflowId = option.workflow.reference.id;
        const selected = workflowId === selectedWorkflowId;
        return (
          <Touchable
            key={workflowId}
            feedback="scale"
            onPress={() => {
              haptics.selection();
              onSelect(workflowId);
              onContinue();
            }}
            disabled={disabled}
            radius={theme.radius.xl}
            accessibilityRole="radio"
            accessibilityLabel={option.accessibilityLabel}
            accessibilityState={{ checked: selected }}
            style={[styles.card, selected && styles.cardSelected]}
          >
            <View style={styles.cardHeader}>
              <View style={[styles.radioMark, selected && styles.radioMarkSelected]}>
                {selected ? <Icon name="check" size={14} color="onTint" /> : null}
              </View>
              <View style={styles.nameRow}>
                <Text variant="headline" style={styles.name}>
                  {option.workflow.definition.label}
                </Text>
                {option.isDefault ? <Badge label="Default" /> : null}
                {option.isRepository ? <Badge label="Repository" /> : null}
              </View>
            </View>
            <TrackPreview
              stations={option.track.stations}
              foreground={theme.desktop.foreground}
              muted={theme.desktop.mutedForeground}
            />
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

import { type DisplayRunner, machineAlertSummary } from "@openducktor/core";
import {
  useRunnerResources,
  VISIBLE_RESOURCES_REFRESH_MS,
} from "@openducktor/frontend-core/queries/runner-resources";
import {
  fullResourceMeasures,
  type ResourceMeasure,
  missingMemoryAlertReason,
  RUNNER_UPDATE_FOR_RESOURCES,
} from "@openducktor/frontend-core/runners/resource-measures";
import { useIsFocused } from "expo-router";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAppHidden } from "@/composition/app-visibility";
import { Icon, type IconName } from "@/ui/icon";
import { DividedCard, SettingsSection } from "@/ui/settings-layout";
import { Text } from "@/ui/text";

const MEASURE_ICONS = {
  cpu: "cpu",
  memory: "memory-stick",
  disk: "hard-drive",
  repositories: "folder-git-2",
  windows_drives: "hard-drive",
} satisfies Record<ResourceMeasure["kind"], IconName>;

/** The used part stands out, and its total stays quiet. */
function MeasureAmount({ measure: { content, alert } }: { measure: ResourceMeasure }) {
  if (content.kind !== "value")
    return (
      <Text variant="footnote" tone="tertiary">
        {content.kind === "loading" ? "Loading…" : "Unavailable"}
      </Text>
    );
  return (
    <Text variant="footnote" tabular tone={alert ? "red" : "tertiary"}>
      <Text variant="footnote" tabular weight="semibold" tone={alert ? "red" : "label"}>
        {content.amount}
      </Text>
      {content.total ? ` / ${content.total}` : null}
    </Text>
  );
}

/** A reason takes the place of the meter. */
function MeasureRow({ measure, runnerName }: { measure: ResourceMeasure; runnerName: string }) {
  const { kind, label, content, alert } = measure;
  return (
    <View
      style={styles.row}
      accessible
      // The color and the icon of a problem are silent, so the label of the row names it.
      accessibilityHint={alert ? machineAlertSummary(alert, runnerName) : undefined}
    >
      <View style={styles.line}>
        <Icon
          name={alert ? "triangle-alert" : MEASURE_ICONS[kind]}
          size={16}
          color={alert ? "redText" : "tertiaryLabel"}
        />
        <Text
          variant="subhead"
          weight="medium"
          tone={alert ? "red" : "label"}
          numberOfLines={1}
          style={styles.label}
        >
          {label}
        </Text>
        <MeasureAmount measure={measure} />
      </View>
      {content.kind === "unavailable" ? (
        <Text variant="footnote" tone="tertiary">
          {content.reason}
        </Text>
      ) : (
        <View style={styles.track}>
          {content.kind === "value" ? (
            <View
              style={[
                styles.fill,
                alert && styles.fillAlert,
                { width: `${content.usedShare * 100}%` },
              ]}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

/**
 * The CPU, the memory, and the disks of an online runner. It reads only while the screen has the
 * focus and the app is in the foreground.
 */
export function RunnerResources({ runner }: { runner: DisplayRunner }) {
  const { runnerId, displayName } = runner;
  const focused = useIsFocused();
  const hidden = useAppHidden();
  const state = useRunnerResources(runnerId, focused && !hidden && VISIBLE_RESOURCES_REFRESH_MS);
  if (state.kind === "none") return null;
  if (state.kind === "runner_update_required")
    return <SettingsSection title="Resources" description={RUNNER_UPDATE_FOR_RESOURCES} />;
  const noMemoryAlert = missingMemoryAlertReason(state) !== null;
  return (
    <SettingsSection title="Resources" description={noMemoryAlert ? "No memory alert" : undefined}>
      <DividedCard>
        {fullResourceMeasures(state).map((measure) => (
          <MeasureRow key={measure.key} measure={measure} runnerName={displayName} />
        ))}
      </DividedCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    gap: theme.space.sm,
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.md,
  },
  line: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  label: { flex: 1, minWidth: 0 },
  track: {
    height: 4,
    overflow: "hidden",
    borderRadius: 2,
    backgroundColor: theme.desktop.muted,
  },
  fill: { height: 4, borderRadius: 2, backgroundColor: theme.desktop.foreground, opacity: 0.7 },
  fillAlert: { backgroundColor: theme.colors.redText, opacity: 1 },
}));

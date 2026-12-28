import {
  useTaskCardStatus,
  type TaskCardStatusProps,
} from "@openducktor/frontend-core/tasks/board/use-task-card-status";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RunnerIcon, RunnerName } from "@/features/runners/runner-field";
import { Icon } from "@/ui/icon";
import { AnchoredPopover, useAnchoredPopover } from "@/ui/anchored-popover";
import { POPOVER_EDGE } from "@/ui/popover-placement";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

export function TaskCardStatus(props: TaskCardStatusProps) {
  const { identity, issues, label } = useTaskCardStatus(props);
  if (!issues.size) return identity ? <RunnerName identity={identity} /> : null;
  return <IssueButton identity={identity} issues={issues} label={label} />;
}

function IssueButton({ identity, issues, label }: ReturnType<typeof useTaskCardStatus>) {
  const { trigger, show, view } = useAnchoredPopover(({ width, height, fontScale }) => ({
    width: Math.min(300 * fontScale, width - 2 * POPOVER_EDGE),
    height,
  }));
  return (
    <View ref={trigger} collapsable={false} style={styles.anchor}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={label}
        feedback="opacity"
        style={styles.button}
        hitSlop={10}
        onPress={show}
      >
        {identity?.problem ? (
          <RunnerIcon status={identity.status} />
        ) : (
          <Icon name="triangle-alert" size={15} colorStyle={styles.warning} />
        )}
        <Text numberOfLines={1} style={styles.name} variant="caption1" tone="amber">
          {identity?.label ?? "Task issues"}
        </Text>
      </Touchable>
      {view.placement && (
        <AnchoredPopover popover={view} accessibilityLabel="Task issues">
          {() => (
            <ScrollView contentContainerStyle={styles.details}>
              {Array.from(issues, ([detail, heading]) => (
                <View key={detail} style={styles.issue}>
                  <Text variant="subhead" weight="semibold">
                    {heading}
                  </Text>
                  <Text selectable variant="footnote" tone="secondary">
                    {detail}
                  </Text>
                </View>
              ))}
            </ScrollView>
          )}
        </AnchoredPopover>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  anchor: { maxWidth: "100%", alignSelf: "flex-start" },
  details: { padding: theme.space.md, gap: theme.space.md },
  button: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 22,
    minWidth: 24,
    justifyContent: "center",
    gap: theme.space.sm,
  },
  warning: { color: theme.desktop.warningMuted },
  name: { flexShrink: 1 },
  issue: { gap: theme.space.xs },
}));

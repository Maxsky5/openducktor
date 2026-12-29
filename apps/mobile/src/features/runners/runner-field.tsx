import {
  canSelectRunner,
  type RunnerChoice,
  type RunnerIdentity,
  useRunnerIdentity,
} from "@openducktor/frontend-core/queries/runners";
import {
  runnerCaption,
  runnerPickerHint,
} from "@openducktor/frontend-core/connection/runner-selection";
import { FormField, MenuSelect } from "@/ui/form-rows";
import { Text } from "@/ui/text";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Icon, type IconName } from "@/ui/icon";
import { StatusDot } from "@/ui/badge";
import type { RunnerSummary } from "@openducktor/contracts";
import type { Tone } from "@/theme/tokens";

// Each state has its own shape, so color is never the only signal.
const indicators = {
  online: { icon: "server", tone: "success" },
  offline: { icon: "server-off", tone: "warning" },
  recovering: { icon: "server-cog", tone: "running" },
  revoked: { icon: "shield-x", tone: "destructive" },
} satisfies Record<RunnerSummary["status"], { icon: IconName; tone: Tone }>;
const unknown = { icon: "server", tone: "neutral" } as const;

export function RunnerIcon({
  status,
  size = 14,
}: {
  status: RunnerSummary["status"] | undefined;
  size?: number;
}) {
  const { icon, tone } = status ? indicators[status] : unknown;
  return (
    <View>
      <Icon name={icon} size={size} colorStyle={styles.icon} />
      <View style={styles.dot}>
        <StatusDot tone={tone} size={6} />
      </View>
    </View>
  );
}

export function TaskRunnerLabel({
  task,
}: {
  task: { runnerId: string | null; pendingRunnerId: string | null };
}) {
  const runnerId = task.runnerId ?? task.pendingRunnerId;
  return runnerId ? (
    <RunnerLabel runnerId={runnerId} pending={Boolean(task.pendingRunnerId)} />
  ) : null;
}
export function RunnerLabel({
  runnerId,
  pending = false,
}: {
  runnerId: string;
  pending?: boolean;
}) {
  const identity = useRunnerIdentity(runnerId, pending);
  return identity ? <RunnerName identity={identity} /> : null;
}

export function RunnerName({
  identity,
  expanded = false,
  iconStyle,
}: {
  identity: RunnerIdentity;
  expanded?: boolean;
  /** The icon column of a row, so the name lines up with the text above it. */
  iconStyle?: StyleProp<ViewStyle>;
}) {
  const { problem, label } = identity;
  return (
    <View style={styles.runner} pointerEvents="none">
      <View style={iconStyle}>
        <RunnerIcon status={identity.status} />
      </View>
      <Text
        numberOfLines={expanded ? 2 : 1}
        variant="caption1"
        tone={problem ? "amber" : "tertiary"}
        style={styles.name}
      >
        {label}
      </Text>
    </View>
  );
}

/** The runner of a screen or a sheet, above its settings. */
export function RunnerHeading({ runner }: { runner: RunnerSummary }) {
  const online = runner.status === "online";
  return (
    <View style={styles.runner}>
      <RunnerIcon status={runner.status} size={18} />
      <Text variant="headline" tone={online ? "label" : "amber"} style={styles.name}>
        {online ? runner.displayName : runnerCaption(runner)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  runner: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, flexShrink: 1 },
  name: { flexShrink: 1 },
  dot: { position: "absolute", right: -2, top: -2 },
  icon: { color: theme.desktop.mutedForeground },
}));

export function RunnerField({
  choice,
  disabled = false,
  showReason = true,
  onSelect,
}: {
  choice: RunnerChoice;
  disabled?: boolean;
  showReason?: boolean;
  onSelect?: (id: string) => void;
}) {
  if (!choice.showRunner) return null;
  if (!canSelectRunner(choice)) {
    if (!choice.reason) return choice.runnerId ? <RunnerLabel runnerId={choice.runnerId} /> : null;
    return showReason ? (
      <Text variant="footnote" tone="secondary">
        {choice.reason}
      </Text>
    ) : null;
  }
  return (
    <FormField label="Runner" hint={showReason ? runnerPickerHint(choice.reason) : null}>
      <MenuSelect
        title="Runner"
        placeholder="Select a runner"
        leading={<RunnerIcon status={choice.runner?.status} size={16} />}
        choices={choice.options.map((item) => ({
          value: item.runnerId,
          label: item.displayName,
          leading: <RunnerIcon status={item.status} size={16} />,
          accessibilityLabel: runnerCaption(item),
        }))}
        selected={choice.runnerId}
        disabled={disabled}
        onSelect={onSelect ?? choice.select}
      />
    </FormField>
  );
}

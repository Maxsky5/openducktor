import { useSessionTarget } from "@/features/session/session-target";
import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeKind } from "@openducktor/contracts";
import { formatRuntimeHandoffLabels } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type { RuntimeHandoffDirection } from "@openducktor/frontend-core/types/agent-orchestrator";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";

const runtimeLabel = (label: string, model: string | undefined) =>
  model ? `${label}, ${model}` : label;

function RuntimeLabel({
  kind,
  label,
  model,
  showRuntimeWithModel,
}: {
  kind: RuntimeKind;
  label: string;
  model: string | undefined;
  showRuntimeWithModel: boolean;
}) {
  const displayText = model
    ? showRuntimeWithModel || label !== RUNTIME_DESCRIPTORS_BY_KIND[kind].label
      ? `${label} · ${model}`
      : model
    : label;
  return (
    <View style={styles.endpoint}>
      <RuntimeIcon runtimeKind={kind} size={14} />
      <Text variant="caption1" weight="medium" style={styles.name}>
        {displayText}
      </Text>
    </View>
  );
}

export function RuntimeHandoffIndicator({
  direction,
  title,
  detail,
  sourceModel,
  destinationModel,
  live = false,
}: {
  direction: RuntimeHandoffDirection;
  title: string;
  detail: string | undefined;
  sourceModel?: string | undefined;
  destinationModel?: string | undefined;
  live?: boolean;
}) {
  const profiles = useHostRuntimeProfiles(useSessionTarget().identity.runnerId);
  const { sameHarness, compactSourceLabel, compactDestinationLabel } = formatRuntimeHandoffLabels({
    fromKind: direction.from,
    fromProfileId: direction.fromProfileId,
    toKind: direction.to,
    toProfileId: direction.toProfileId,
    profiles,
  });
  return (
    <View style={styles.indicator} accessibilityLiveRegion={live ? "polite" : "none"}>
      <View style={styles.heading}>
        <Text variant="caption1" tone="secondary" weight="medium">
          {title}
        </Text>
        <View
          accessible
          accessibilityRole="text"
          accessibilityLabel={`${runtimeLabel(compactSourceLabel, sourceModel)} to ${runtimeLabel(compactDestinationLabel, destinationModel)}`}
          style={styles.route}
        >
          <RuntimeLabel
            kind={direction.from}
            label={compactSourceLabel}
            model={sourceModel}
            showRuntimeWithModel={sameHarness}
          />
          <Icon name="arrow-right" color="secondaryLabel" size={14} />
          <RuntimeLabel
            kind={direction.to}
            label={compactDestinationLabel}
            model={destinationModel}
            showRuntimeWithModel={sameHarness}
          />
        </View>
      </View>
      {detail ? (
        <Text variant="caption1" tone="secondary">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  indicator: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    paddingVertical: theme.space.sm,
    gap: theme.space.xs,
  },
  heading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.space.xs,
  },
  route: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    maxWidth: "100%",
    gap: theme.space.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.fill,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.xs,
  },
  endpoint: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: theme.space.xs },
  name: { flexShrink: 1 },
}));

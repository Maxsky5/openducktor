import { Button } from "@/ui/button";
import { useSubagentAction } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { runFacts } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import type { RunnerWorkspaceRef, SubagentRun } from "@openducktor/contracts";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Icon, type IconName } from "@/ui/icon";
import { Text } from "@/ui/text";
import { SessionFact } from "./session-fact";

const FACT_ICONS = {
  Profile: "layers",
  Requested: "cpu",
  Reported: "check-check",
  "Waiting for": "hourglass",
  Delivery: "send",
  "Next step": "arrow-right",
  Prompt: "message-square-text",
} satisfies Record<ReturnType<typeof runFacts>[number]["label"], IconName>;

export function SubagentFacts({ run, prompt }: { run: SubagentRun; prompt?: string }) {
  const profiles = useHostRuntimeProfiles();
  return (
    <>
      {runFacts(run, profiles, prompt).map(({ label, value }) => (
        <SessionFact
          key={label}
          label={label}
          icon={<Icon name={FACT_ICONS[label]} size={16} color="secondaryLabel" />}
        >
          <Text variant="footnote" selectable style={styles.value}>
            {value}
          </Text>
        </SessionFact>
      ))}
    </>
  );
}

export function SubagentAction({ scope, run }: { scope: RunnerWorkspaceRef; run: SubagentRun }) {
  const action = useSubagentAction(scope, run);
  if (!action.errors.length && !action.label) return null;
  return (
    <View style={styles.actions}>
      {action.errors.length > 0 && (
        <Text
          variant="footnote"
          selectable
          tone="red"
          style={styles.message}
          accessibilityLiveRegion="polite"
        >
          {action.errors.join("\n")}
        </Text>
      )}
      {action.warning && (
        <Text variant="footnote" tone="amber" style={styles.message}>
          {action.warning}
        </Text>
      )}
      {action.label && (
        <Button
          command
          size="sm"
          variant="outline"
          accessibilityLabel={`${action.label} · ${run.title}`}
          accessibilityHint={action.warning ?? undefined}
          label={action.label}
          loading={action.pending}
          onPress={action.submit}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  value: { flexShrink: 1 },
  message: { alignSelf: "stretch" },
  actions: {
    alignItems: "flex-end",
    paddingHorizontal: theme.space.md,
    paddingBottom: theme.space.sm,
    gap: theme.space.xs,
  },
}));

import type { RunnerSummary } from "@openducktor/contracts";
import {
  runnerReconnectGuide,
  runnerStartCommand,
} from "@openducktor/frontend-core/queries/runner-management";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { EmptyState } from "@/ui/states";
import { Text } from "@/ui/text";
import { RegistrationValue } from "./registration-value";
import { RunnerIcon } from "./runner-field";

type ProblemRunner = Pick<RunnerSummary, "kind" | "status"> | undefined;

/** How to bring an offline runner back, as the desktop Reconnect guide. Null for other runners. */
export function ReconnectGuide({ runner }: { runner: ProblemRunner }) {
  if (runner?.kind !== "remote" || runner.status !== "offline") return null;
  return (
    <View style={styles.guide}>
      <Text variant="subhead" tone="tertiary">
        {runnerReconnectGuide.running}
      </Text>
      <Text variant="subhead" tone="tertiary">
        {runnerReconnectGuide.stopped}
      </Text>
      <RegistrationValue value={runnerStartCommand("npx")} />
    </View>
  );
}

/** Fills a view that needs its runner, with the way back to an offline one. */
export function RunnerProblem({
  runner,
  title,
  message,
}: {
  runner: ProblemRunner;
  title: string;
  message: string | null;
}) {
  return (
    <EmptyState
      mark={<RunnerIcon status={runner?.status} size={26} />}
      title={title}
      message={message ?? undefined}
      action={<ReconnectGuide runner={runner} />}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  guide: { width: "100%", maxWidth: 420, gap: theme.space.sm },
}));

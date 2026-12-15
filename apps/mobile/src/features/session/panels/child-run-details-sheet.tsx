import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import {
  runOutcome,
  runStatus,
} from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { useChildRuns } from "@openducktor/frontend-core/sessions/session-view/use-child-runs";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RuntimeIcon } from "@/ui/brand-icons";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { SessionFact } from "../session-fact";
import { SubagentAction, SubagentFacts } from "../subagent-run";

export function ChildRunDetailsSheet({
  chat,
  visible,
  onClose,
}: {
  chat: SubagentChat;
  visible: boolean;
  onClose: () => void;
}) {
  return (
    <InPlaceSheet title="Run details" visible={visible} onClose={onClose}>
      <RunList chat={chat} />
    </InPlaceSheet>
  );
}

function RunList({ chat }: { chat: SubagentChat }) {
  const { scope, details } = useChildRuns(chat);
  if (!details.length)
    return (
      <Text variant="footnote" tone="secondary">
        Run history unavailable. Check the messages in this session.
      </Text>
    );
  return details.map(({ run, number, prompt }) => {
    const outcome = runOutcome(run);
    return (
      <View style={styles.card} key={run.runId}>
        <View style={styles.details}>
          <Text accessibilityRole="header" variant="subhead" weight="semibold">
            {run.title}
          </Text>
          <Text variant="footnote" tone="secondary">{`Run ${number} · ${runStatus(run)}`}</Text>
          <SessionFact
            label="Harness"
            icon={<RuntimeIcon runtimeKind={run.model.runtimeKind} size={16} />}
          >
            <Text variant="footnote">
              {RUNTIME_DESCRIPTORS_BY_KIND[run.model.runtimeKind].label}
            </Text>
          </SessionFact>
          <SubagentFacts run={run} prompt={prompt} />
          {outcome && (
            <View style={styles.outcome}>
              <Text variant="footnote" weight="medium">
                Outcome
              </Text>
              <Text variant="footnote" selectable tone={run.problem ? "red" : "label"}>
                {outcome}
              </Text>
            </View>
          )}
        </View>
        {!chat.readOnly && <SubagentAction run={run} scope={scope} />}
      </View>
    );
  });
}

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.desktop.chatSurface,
    borderRadius: theme.radius.md,
    borderWidth: theme.hairline,
    borderColor: theme.desktop.border,
    marginBottom: theme.space.md,
  },
  details: { gap: theme.space.sm, padding: theme.space.md },
  outcome: { gap: theme.space.xs },
}));

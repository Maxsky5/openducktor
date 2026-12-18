import type { SubagentChat } from "@openducktor/frontend-core/queries/subagents";
import { runStatus } from "@openducktor/frontend-core/sessions/session-view/subagent-run-details";
import { subagentControls } from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useChildRuns } from "@openducktor/frontend-core/sessions/session-view/use-child-runs";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { SubagentAction, SubagentRunDetails } from "../subagent-run";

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
  const { scope, details, modelScope } = useChildRuns(chat);
  if (!details.length)
    return (
      <Text variant="footnote" tone="secondary">
        Run history unavailable. Check the messages in this session.
      </Text>
    );
  return details.map(({ run, number, prompt }) => {
    const controls = chat.readOnly ? null : subagentControls(scope, run);
    return (
      <View style={styles.card} key={run.runId}>
        <SubagentRunDetails
          run={run}
          prompt={prompt}
          status={`Run ${number} · ${runStatus(run)}`}
          modelScope={modelScope}
        />
        {controls && <SubagentAction controls={controls} />}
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
}));

import { isGoalSlashCommand } from "@openducktor/contracts";
import type { AgentChatComposerSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { routinePromptDraft } from "@openducktor/frontend-core/routines/routine-prompt";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { type ReactElement, useMemo } from "react";
import { Text as NativeText, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { Text } from "@/ui/text";
import { ModelMentionText } from "./model-mention";
import { ReferenceChip } from "./reference-chip";

const segmentChip = (segment: AgentChatComposerSegment): ReactElement | null => {
  switch (segment.kind) {
    case "slash_command":
      return isGoalSlashCommand(segment.command) ? (
        <ReferenceChip kind="goal" label="Goal" />
      ) : (
        <ReferenceChip kind="slash_command" label={`/${segment.command.trigger}`} />
      );
    case "file_reference":
      return <ReferenceChip kind="file" label={segment.file.name} fileKind={segment.file.kind} />;
    case "skill_mention":
      return <ReferenceChip kind="skill" label={segment.skill.name} />;
    case "subagent_reference":
      return <ReferenceChip kind="subagent" label={segment.subagent.name} />;
    case "pull_request_reference":
      return (
        <ReferenceChip kind="pull_request" label={pullRequestChipLabel(segment.pullRequest)} />
      );
    default:
      return null;
  }
};

/** The start of a saved prompt, for a card. */
export function RoutinePromptPreview({ prompt }: { prompt: string }): ReactElement {
  // A text with a line limit draws the chips after its last line over its start.
  return (
    <View style={styles.preview}>
      <RoutinePromptText prompt={prompt} />
    </View>
  );
}

/** The desktop `RoutinePromptView`: a saved prompt with its references as the chips of the chat. */
export function RoutinePromptText({ prompt }: { prompt: string }): ReactElement {
  const { segments } = useMemo(() => routinePromptDraft(prompt), [prompt]);
  return (
    <Text selectable style={styles.text}>
      {segments.map((segment) => {
        const { id } = segment;
        if (segment.kind === "text") return <NativeText key={id}>{segment.text}</NativeText>;
        if (segment.kind === "model_mention")
          return <ModelMentionText key={id} target={segment.target} />;
        return (
          <View key={id} style={styles.chip}>
            {segmentChip(segment)}
          </View>
        );
      })}
    </Text>
  );
}

const LINE_HEIGHT = 24;
const PREVIEW_LINES = 3;

const styles = StyleSheet.create((theme, rt) => ({
  preview: { maxHeight: PREVIEW_LINES * LINE_HEIGHT * rt.fontScale, overflow: "hidden" },
  text: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: LINE_HEIGHT,
    color: theme.desktop.cardForeground,
  },
  // As the chips of a user message: a 16-point placeholder aligns the capsule with the text.
  chip: {
    maxWidth: "100%",
    flexShrink: 1,
    marginHorizontal: theme.space.xs,
    height: rt.fontScale > 1.2 ? "auto" : 16 + 6 * (rt.fontScale - 1),
  },
}));

import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  INVALID_ROUTINE_TOOL_RESULT_MESSAGE,
  isInvalidRoutineToolResult,
  readRoutineToolResult,
  type TranscriptRoutine,
  transcriptRoutineFacts,
} from "@openducktor/frontend-core/sessions/messages/routine-tool-call";
import { type ComponentProps, memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { Text } from "@/ui/text";
import { ToolCallRow } from "./tool-call-row";

/**
 * The desktop `AgentChatRoutineTool`: the tool line, then the card of the Routine that the call
 * saved. The app has no Routines page, so the card has no Open.
 */
export const RoutineToolRow = memo(function RoutineToolRow({
  meta,
  displayName,
  ...row
}: ComponentProps<typeof ToolCallRow> & { meta: ToolMeta }): ReactElement {
  const routine = useMemo(() => readRoutineToolResult(meta), [meta]);
  return (
    <View style={styles.section} accessibilityLabel={displayName}>
      <ToolCallRow meta={meta} displayName={displayName} {...row} />
      {routine ? <RoutineResultCard routine={routine} /> : null}
      {isInvalidRoutineToolResult(meta, routine) ? (
        <Text accessibilityRole="alert" style={styles.invalid}>
          {INVALID_ROUTINE_TOOL_RESULT_MESSAGE}
        </Text>
      ) : null}
    </View>
  );
});

function RoutineResultCard({ routine }: { routine: TranscriptRoutine }): ReactElement {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{routine.name}</Text>
      <View style={styles.facts}>
        {transcriptRoutineFacts(routine).map((fact) => (
          <View key={fact.label} style={styles.fact}>
            <Text style={styles.label}>{fact.label}</Text>
            <Text selectable style={styles.value}>
              {fact.value}
            </Text>
          </View>
        ))}
      </View>
      <Text numberOfLines={3} style={styles.prompt}>
        {routine.prompt}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.sm },
  invalid: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.destructive,
    paddingHorizontal: theme.space.xs,
  },
  // The card of `TaskToolRow`.
  card: {
    gap: theme.space.md,
    marginBottom: theme.space.md,
    padding: theme.space.lg,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
    boxShadow: theme.shadows.card,
    overflow: "hidden",
  },
  title: {
    ...sansWeight("semibold"),
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
    color: theme.desktop.cardForeground,
  },
  facts: { flexDirection: "row", flexWrap: "wrap", rowGap: theme.space.sm },
  fact: { width: "50%", paddingRight: theme.space.sm },
  label: {
    ...sansWeight("regular"),
    fontSize: 12,
    lineHeight: 16,
    color: theme.desktop.mutedForeground,
  },
  value: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.cardForeground,
  },
  prompt: {
    ...sansWeight("regular"),
    fontSize: 14,
    lineHeight: 20,
    color: theme.desktop.mutedForeground,
  },
}));

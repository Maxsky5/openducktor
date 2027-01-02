import type { RoutineApprovalReview } from "@openducktor/contracts";
import { routineApprovalView } from "@openducktor/frontend-core/sessions/pending-input/routine-approval-model";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { Text } from "@/ui/text";
import { RoutinePromptText } from "../routine-prompt-text";

function Value({ label, children }: { label: string; children: string }): ReactElement {
  return (
    <View>
      <Text style={[styles.line, styles.muted]}>{label}</Text>
      <Text selectable style={styles.line}>
        {children}
      </Text>
    </View>
  );
}

/** The desktop `RoutineApprovalDetails`: every value that the approval saves. */
export function RoutineApprovalDetails({
  title,
  review,
}: {
  title: string | undefined;
  review: RoutineApprovalReview;
}): ReactElement {
  const { effect, prompt, facts, changes } = routineApprovalView(review);
  return (
    <View style={styles.details}>
      <View>
        <Text selectable style={styles.title}>
          {title}
        </Text>
        <Text style={styles.line}>{effect}</Text>
      </View>
      {prompt === null ? null : (
        <View style={styles.field}>
          <Text style={[styles.line, styles.muted]}>Prompt</Text>
          <View style={styles.box}>
            <RoutinePromptText prompt={prompt} />
          </View>
        </View>
      )}
      {facts.length > 0 ? (
        <View style={styles.facts}>
          {facts.map(({ label, value }) => (
            <View key={label} style={styles.fact}>
              <Value label={label}>{value}</Value>
            </View>
          ))}
        </View>
      ) : null}
      {changes.map(({ setting, before, after }) => (
        <View key={setting} style={styles.field}>
          <Text style={[styles.line, styles.strong]}>{setting}</Text>
          <View style={styles.box}>
            <Value label="Before">{before}</Value>
            <Value label="After">{after}</Value>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  details: { gap: theme.space.sm },
  facts: { flexDirection: "row", flexWrap: "wrap", rowGap: theme.space.sm },
  fact: { width: "50%", paddingRight: theme.space.sm },
  field: { gap: theme.space.xs },
  line: { ...theme.type.footnote, color: theme.desktop.foreground },
  muted: { color: theme.desktop.mutedForeground },
  strong: { ...sansWeight("medium") },
  title: { ...theme.type.callout, ...sansWeight("medium"), color: theme.desktop.foreground },
  box: {
    gap: theme.space.xs,
    padding: theme.space.sm,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
}));

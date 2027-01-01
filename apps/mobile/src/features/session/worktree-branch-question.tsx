import type { TaskWorktreeRestoreSource } from "@openducktor/contracts";
import {
  restoreSourceKey,
  restoreSourceName,
  type WorktreeBranchChoice,
  worktreeChoiceCopy,
} from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { useAppTheme } from "@/theme/app-theme-context";
import { Callout } from "@/ui/callout";
import { ConfirmModal } from "@/ui/confirm-dialog";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

const NO_SOURCES: readonly TaskWorktreeRestoreSource[] = [];

/** The desktop `WorktreeBranchDialog`: asks for the branch of a worktree restore. */
export function WorktreeBranchQuestion({
  choice,
}: {
  choice: WorktreeBranchChoice | null;
}): ReactElement {
  const [picked, setPicked] = useState<TaskWorktreeRestoreSource | null>(null);
  const sources = choice?.sources ?? NO_SOURCES;
  const source = sources.find((entry) => entry === picked) ?? sources[0] ?? null;
  const copy = worktreeChoiceCopy(sources);
  return (
    <ConfirmModal
      question={
        choice && {
          title: copy.title,
          message: copy.description,
          confirmLabel: copy.confirmLabel,
          icon: copy.kind === "restore" ? "rotate-ccw" : "git-branch",
        }
      }
      onAnswer={(confirmed) => choice?.answer(confirmed ? source : null)}
    >
      {copy.kind === "restore" ? (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
          <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel="Task branch">
            {sources.map((entry) => (
              <BranchCard
                key={restoreSourceKey(entry)}
                name={restoreSourceName(entry)}
                selected={entry === source}
                onPress={() => setPicked(entry)}
              />
            ))}
          </View>
        </ScrollView>
      ) : (
        <View style={styles.warning}>
          <Callout size="sm" tone="warning" message={copy.warning} />
        </View>
      )}
    </ConfirmModal>
  );
}

function BranchCard({
  name,
  selected,
  onPress,
}: {
  name: string;
  selected: boolean;
  onPress: () => void;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <Touchable
      feedback="scale"
      radius={theme.radius.lg}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      style={[styles.card, selected && styles.cardSelected]}
    >
      <Text variant="mono" numberOfLines={1} ellipsizeMode="middle" style={styles.name}>
        {name}
      </Text>
      <View style={[styles.mark, selected && styles.markSelected]}>
        {selected ? <Icon name="check" size={13} color="onTint" /> : null}
      </View>
    </Touchable>
  );
}

const styles = StyleSheet.create((theme) => ({
  scroll: { flexGrow: 0, maxHeight: 280, marginTop: theme.space.md },
  warning: { marginTop: theme.space.md },
  list: { gap: theme.space.sm },
  card: {
    minHeight: theme.touchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.input,
  },
  cardSelected: { borderColor: theme.colors.tint },
  // The size of a branch in a `PickerRow`.
  name: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20 },
  mark: {
    width: 20,
    height: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: theme.desktop.mutedForeground,
  },
  markSelected: { borderColor: theme.colors.tint, backgroundColor: theme.colors.tintFill },
}));

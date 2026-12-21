import {
  SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
  type SessionPullRequestMergeControl,
} from "@openducktor/frontend-core/sessions/pull-requests/session-pull-request-merge-action";
import { type ReactElement, useCallback } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFeedbackStore } from "@/app-shell/app-services";
import { toCommandFailure } from "@/host-session/command-outcome";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { PickerRow } from "@/ui/picker-row";

/**
 * The choice of what happens when the pull request of a chat merges, as the desktop session
 * details choice. A choice closes the sheet and saves it on the host.
 */
export function SessionPullRequestMergeSheet({
  visible,
  control,
  onClose,
}: {
  visible: boolean;
  control: SessionPullRequestMergeControl;
  onClose: () => void;
}): ReactElement {
  const { feedback } = useFeedbackStore();
  const { choices, selected, save } = control;
  const select = useCallback(
    (value: string) => {
      onClose();
      const next = choices.find((entry) => entry.value === value);
      if (!next || next.value === selected.value) return;
      save(next).catch((cause: unknown) => {
        const failure = toCommandFailure(cause, "Could not save the pull request choice");
        feedback.show(failure.kind === "unknown" ? "warning" : "error", failure.title, {
          description: failure.message,
        });
      });
    },
    [choices, feedback, onClose, save, selected.value],
  );
  return (
    <InPlaceSheet
      visible={visible}
      title={SESSION_PULL_REQUEST_MERGE_ACTION_LABEL}
      onClose={onClose}
      padded={false}
      background="surface"
    >
      <View style={styles.list}>
        {choices.map((entry) => (
          <PickerRow
            key={entry.value}
            id={entry.value}
            title={entry.label}
            subtitle={entry.description}
            selected={entry.value === selected.value}
            onSelect={select}
          />
        ))}
      </View>
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { paddingTop: theme.space.xs },
}));

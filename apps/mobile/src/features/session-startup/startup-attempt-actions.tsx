import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { StartupAttempt } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import {
  canOpenStartupAttempt,
  startupIsPending,
} from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { toastStyles } from "@/feedback/toast-styles";
import { Button, type ButtonProps } from "@/ui/button";
import { useOpenStartupSession } from "./use-open-startup-session";

type StartupAttemptActionsProps = {
  attempt: StartupAttempt;
  onContinueInBackground?: (() => void) | undefined;
  onEditChoices?: (() => void) | undefined;
};

export function StartupAttemptActions(props: StartupAttemptActionsProps): ReactElement | null {
  const connection = useClientConnection();
  const openSession = useOpenStartupSession();
  const actions = startupActionButtons(props, () =>
    connection.startupAttempts.dismiss(props.attempt.id),
  );
  const saved =
    props.attempt.ownership.state === "saved" && props.attempt.presentation !== "inline";
  const openableDraft =
    props.attempt.presentation === "notification" &&
    props.attempt.navigationTarget?.kind === "workspace_session_draft";
  const showOpenButton = saved || openableDraft;
  if (actions.length === 0 && !showOpenButton) return null;
  // A toast puts its small buttons in one row under its text, as a message toast.
  const toast = props.attempt.presentation === "notification";
  return (
    <View style={toast ? toastStyles.actions : styles.footer}>
      {actions.length > 0 ? (
        <View style={styles.actions}>
          {actions.map((action) => (
            <Button
              key={action.label}
              variant="outline"
              size="sm"
              style={toast ? undefined : styles.action}
              {...action}
            />
          ))}
        </View>
      ) : null}
      {showOpenButton ? (
        <Button
          label={openableDraft ? "Open draft" : "Open session"}
          icon="arrow-up-right"
          variant="filled"
          size={toast ? "sm" : "md"}
          onPress={() => openSession(props.attempt.id)}
          disabled={!canOpenStartupAttempt(props.attempt)}
          fill={!toast}
          style={toast ? toastStyles.flatAction : undefined}
        />
      ) : null}
    </View>
  );
}

function startupActionButtons(
  { attempt, onContinueInBackground, onEditChoices }: StartupAttemptActionsProps,
  dismiss: () => void,
): ButtonProps[] {
  const phase = attempt.status.phase;
  const running = startupIsPending(attempt);
  const actions: ButtonProps[] = [];
  if (running) {
    if (onContinueInBackground)
      actions.push({
        label: "Continue in background",
        icon: "layers",
        variant: "outline",
        onPress: onContinueInBackground,
      });
  } else {
    for (const action of attempt.recoveryActions ?? [])
      actions.push({
        label: action.label,
        command: true,
        onPress: () => {
          void action.run();
        },
      });
    if (attempt.ownership.state === "not_saved" && onEditChoices)
      actions.push({ label: "Edit choices", onPress: onEditChoices });
    if (attempt.presentation === "dialog" && phase !== "ready")
      actions.push({
        label: "Dismiss",
        variant: "plain",
        onPress: dismiss,
      });
  }
  return actions;
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flexShrink: 0,
    gap: theme.space.sm,
    paddingTop: theme.space.sm,
    borderTopWidth: theme.hairline,
    borderTopColor: theme.desktop.border,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.space.sm },
  action: { minHeight: theme.touchTarget },
}));

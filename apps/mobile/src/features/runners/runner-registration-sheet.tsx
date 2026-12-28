import {
  type RunnerLauncher,
  type RunnerManagement as Manage,
  runnerLaunchers,
  runnerRegistration,
} from "@openducktor/frontend-core/queries/runner-management";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { Text } from "@/ui/text";
import { SegmentedControl } from "@/ui/fields";
import { Callout } from "@/ui/callout";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { DividedCard, SettingsSection } from "@/ui/settings-layout";
import { StatusPill } from "@/ui/status-pill";

type Issued = NonNullable<Manage["issued"]>;

export function RegistrationValue({ value, secret = false }: { value: string; secret?: boolean }) {
  const { copyText } = useClipboardCopy();
  const [visible, setVisible] = useState(false);
  const hidden = secret && !visible;
  return (
    <DividedCard>
      <View style={styles.valueRow}>
        <View style={styles.value}>
          <Text
            variant="monoSmall"
            selectable={!hidden}
            accessibilityLabel={hidden ? "Token hidden" : undefined}
          >
            {hidden ? "•••• •••• ••••" : value}
          </Text>
        </View>
        {secret && (
          <IconButton
            icon="eye"
            size={18}
            selected={visible}
            color={visible ? "tint" : "secondaryLabel"}
            accessibilityLabel={visible ? "Hide token" : "Show token"}
            onPress={() => setVisible(!visible)}
          />
        )}
        <IconButton
          icon="copy"
          size={18}
          accessibilityLabel={secret ? "Copy token" : "Copy command"}
          onPress={() =>
            void copyText(value, {
              copied: secret ? "Token copied." : "Command copied.",
              failed: secret ? "The token was not copied." : "The command was not copied.",
            })
          }
        />
      </View>
    </DividedCard>
  );
}

function RegistrationSteps({ issued, waiting }: { issued: Issued; waiting: boolean }) {
  const [launcher, setLauncher] = useState<RunnerLauncher>("npx");
  const { warning, command, installHint } = runnerRegistration(issued.serverUrl, launcher);
  return (
    <View style={styles.content}>
      {waiting && (
        <View style={styles.waiting}>
          <StatusPill label="Waiting for connection" busy variant="secondary" />
        </View>
      )}
      <SettingsSection
        title="1. Run on the other computer"
        description="Requires Git and Node.js 24.14 or later."
      >
        <SegmentedControl
          label="Run with"
          options={runnerLaunchers}
          value={launcher}
          onChange={setLauncher}
        />
        {warning && <Callout tone="warning" message={warning} size="sm" />}
        <RegistrationValue value={command} />
        <Text variant="footnote" tone="secondary">
          {installHint}
        </Text>
        {issued.targetRunnerId && (
          <Text variant="footnote">Use the original runner profile and data folder.</Text>
        )}
      </SettingsSection>
      <SettingsSection
        title="2. Paste the token"
        trailing={
          <Text variant="footnote" tone="secondary">
            Expires at {new Date(issued.expiresAtMs).toLocaleTimeString()}
          </Text>
        }
        description="The terminal hides your input. Press Enter and leave it open."
      >
        <RegistrationValue value={issued.token} secret />
      </SettingsSection>
    </View>
  );
}

export function RunnerRegistrationSheet({
  manage,
  onSelect,
}: {
  manage: Manage;
  onSelect?: (runnerId: string) => void;
}) {
  const { issued, dismissToken, result } = manage;
  const connected = result?.connected;
  const failed = manage.list.error ? manage.list : manage.tokens.error ? manage.tokens : null;
  return (
    <InPlaceSheet
      visible={!!issued}
      title={issued?.targetRunnerId ? "Reconnect your runner" : "Connect a runner"}
      onClose={dismissToken}
      closeControl={false}
      footer={
        <View style={styles.status}>
          <Button variant="outline" icon="x" label="Close" onPress={dismissToken} />
          {connected && onSelect && (
            <Button
              icon="folder-git"
              label="Set up repositories"
              onPress={() => {
                dismissToken();
                onSelect(connected.runnerId);
              }}
            />
          )}
        </View>
      }
    >
      {failed && (
        <Callout
          tone="destructive"
          title="Cannot check the connection"
          message={failed.error?.message}
          action={
            <Button icon="refresh" label="Retry" size="sm" onPress={() => void failed.refetch()} />
          }
        />
      )}
      {result ? (
        <Callout
          tone={connected ? "success" : "info"}
          title={result.title}
          message={result.message}
        />
      ) : issued ? (
        <RegistrationSteps key={issued.tokenId} issued={issued} waiting={!failed} />
      ) : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.xl },
  waiting: { alignItems: "center" },
  valueRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingStart: theme.space.md,
    paddingEnd: theme.space.xs,
    paddingVertical: theme.space.sm,
  },
  value: { flex: 1, paddingEnd: theme.space.xs },
  status: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
}));

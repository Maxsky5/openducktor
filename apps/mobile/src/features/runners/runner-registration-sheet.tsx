import {
  type RunnerLauncher,
  type RunnerManagement as Manage,
  runnerLaunchers,
  runnerRegistration,
} from "@openducktor/frontend-core/queries/runner-management";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { SegmentedControl } from "@/ui/fields";
import { Callout } from "@/ui/callout";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { SettingsSection } from "@/ui/settings-layout";
import { StatusPill } from "@/ui/status-pill";
import { RegistrationValue } from "./registration-value";

type Issued = NonNullable<Manage["issued"]>;

export const tokenExpiry = (expiresAtMs: number) =>
  `Expires at ${new Date(expiresAtMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;

function RegistrationSteps({ issued }: { issued: Issued }) {
  const [launcher, setLauncher] = useState<RunnerLauncher>("npx");
  const { warning, command, installHint } = runnerRegistration(issued.serverUrl, launcher);
  return (
    <View style={styles.content}>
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
        <Text variant="footnote" tone="tertiary">
          {installHint}
          {issued.targetRunnerId ? " Use the original runner profile and data folder." : null}
        </Text>
      </SettingsSection>
      <SettingsSection
        title="2. Paste the token"
        trailing={
          <Text variant="footnote" tone="tertiary">
            {tokenExpiry(issued.expiresAtMs)}
          </Text>
        }
      >
        <RegistrationValue value={issued.token} secret />
        <Text variant="footnote" tone="tertiary">
          The terminal hides your input. Press Enter and leave it open.
        </Text>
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
      title={issued?.targetRunnerId ? "Reconnect runner" : "Connect a runner"}
      intro={
        issued && !result && !failed ? (
          <View style={styles.waiting}>
            <StatusPill label="Waiting for connection" busy variant="secondary" />
          </View>
        ) : null
      }
      onClose={dismissToken}
      closeControl={false}
      footer={
        <View style={styles.status}>
          <Button variant="outline" icon="x" label="Close" size="lg" onPress={dismissToken} />
          {connected && onSelect && (
            <Button
              icon="folder-git"
              label="Set up repositories"
              size="lg"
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
        <RegistrationSteps key={issued.tokenId} issued={issued} />
      ) : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.xl },
  waiting: { alignItems: "flex-start", paddingHorizontal: theme.space.xs },
  status: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
}));

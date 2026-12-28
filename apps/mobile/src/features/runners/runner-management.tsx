import type { DisplayRunner } from "@openducktor/core";
import { runnerNameSchema } from "@openducktor/contracts";
import {
  type useRunnerManagement,
  runnerRegistrationWarning,
  runnerRevocationWarning,
} from "@openducktor/frontend-core/queries/runner-management";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { TextField } from "@/ui/fields";
import { FormBody } from "@/ui/form-rows";
import { SettingsSection } from "@/ui/settings-layout";
import { Callout } from "@/ui/callout";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { useConfirm } from "@/ui/confirm-dialog";
import { runnerCaption } from "@openducktor/frontend-core/connection/runner-selection";

type Manage = ReturnType<typeof useRunnerManagement>;

function RegistrationToken({ manage }: { manage: Manage }) {
  const { issued, dismissToken } = manage;
  const { copyText } = useClipboardCopy();
  const warning = issued && runnerRegistrationWarning(issued.serverUrl);
  const recovery = manage.change.variables?.kind === "token" && !!manage.change.variables.runnerId;
  return (
    <InPlaceSheet
      visible={!!issued}
      title={recovery ? "Recovery token" : "Registration token"}
      onClose={dismissToken}
    >
      {issued ? (
        <FormBody>
          <Text>
            Copy this token now. It appears only once and expires at{" "}
            {new Date(issued.expiresAtMs).toLocaleString()}.
          </Text>
          <Text variant="monoSmall" selectable>
            {issued.token}
          </Text>
          <Button
            label="Copy token"
            icon="copy"
            onPress={() =>
              void copyText(issued.token, {
                copied: "Token copied.",
                failed: "The token was not copied.",
              })
            }
          />
          <Text>
            Run this command on the runner. Replace the server address and token.
            {recovery ? " Use the original runner profile and data folder." : ""}
          </Text>
          <Text variant="monoSmall" selectable>
            openducktor runner --server &lt;url&gt; --token &lt;token&gt;
          </Text>
          {warning ? (
            <Callout tone="warning" title="Check the server address" message={warning} />
          ) : null}
          <Text variant="footnote" tone="secondary">
            Server address
          </Text>
          <Text variant="monoSmall" selectable>
            {issued.serverUrl}
          </Text>
          <Text variant="footnote" tone="secondary">
            Token ID
          </Text>
          <Text variant="monoSmall" selectable>
            {issued.tokenId}
          </Text>
        </FormBody>
      ) : null}
    </InPlaceSheet>
  );
}

function RunnerCard({ machine, manage }: { machine: DisplayRunner; manage: Manage }) {
  const confirm = useConfirm();
  const { displayName, registeredName, runnerId, kind, status, platform, appVersion, reason } =
    machine;
  const [name, setName] = useState<string | null>(null);
  const validation = runnerNameSchema.safeParse(name);
  const { change } = manage;
  const pending = change.isPending;
  const revoke = async () => {
    if (
      await confirm({
        title: `Revoke access for ${displayName}?`,
        message: runnerRevocationWarning,
        confirmLabel: "Revoke runner",
        destructive: true,
        icon: "server",
      })
    )
      change.mutate({ kind: "revoke", runnerId });
  };
  return (
    <View style={styles.card}>
      <Text variant="headline">{runnerCaption(machine)}</Text>
      <Text variant="footnote" tone="secondary">
        {[kind === "remote" ? "Remote" : "Embedded", platform, appVersion]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <Text variant="monoSmall" selectable>
        {runnerId}
      </Text>
      {reason ? <Text variant="footnote">{reason}</Text> : null}
      {name === null ? (
        <View style={styles.actions}>
          <Button
            variant="outline"
            size="sm"
            label="Rename"
            disabled={pending}
            onPress={() => setName(registeredName)}
          />
          {status === "revoked" ? (
            <Button
              variant="outline"
              command
              size="sm"
              label="Create recovery token"
              disabled={pending}
              onPress={() => change.mutate({ kind: "token", runnerId })}
            />
          ) : kind === "remote" ? (
            <Button
              variant="destructive"
              command
              size="sm"
              label="Revoke access"
              disabled={pending}
              onPress={() => void revoke()}
            />
          ) : null}
        </View>
      ) : (
        <>
          <TextField
            label="Runner name"
            value={name}
            onChangeText={setName}
            maxLength={128}
            editable={!pending}
            autoCorrect={false}
          />
          <View style={styles.actions}>
            <Button
              label="Cancel"
              size="sm"
              variant="outline"
              disabled={pending}
              onPress={() => setName(null)}
            />
            <Button
              label="Save name"
              size="sm"
              command
              disabled={pending || !validation.success || validation.data === registeredName}
              onPress={() => {
                if (validation.success)
                  change.mutate(
                    { kind: "rename", runnerId, displayName: validation.data },
                    { onSuccess: () => setName(null) },
                  );
              }}
            />
          </View>
        </>
      )}
    </View>
  );
}

export function RunnerManagement({ manage }: { manage: Manage }) {
  const { list, tokens, change } = manage;
  const runners = list.data?.runners ?? [];
  const pending = change.isPending;
  return (
    <>
      <SettingsSection
        title="Machines"
        description="Register a machine to run agents, Git and terminals on it. Attach a checkout for each workspace."
      >
        {runners.map((machine) => (
          <RunnerCard key={machine.runnerId} machine={machine} manage={manage} />
        ))}
        {list.data && !runners.length ? <Text>No runners registered.</Text> : null}
        {change.error ? (
          <Callout
            tone="destructive"
            title="The change did not finish"
            message={change.error.message}
          />
        ) : null}
        <Button
          label="Create registration token"
          command
          loading={pending}
          onPress={() => change.mutate({ kind: "token" })}
        />
        <RegistrationToken manage={manage} />
      </SettingsSection>
      <SettingsSection
        title="Unused tokens"
        description="Each token works once for 15 minutes."
        trailing={
          <Button
            label="Refresh"
            size="sm"
            variant="plain"
            disabled={pending || tokens.isFetching}
            onPress={() => void tokens.refetch()}
          />
        }
      >
        {tokens.error ? (
          <Callout
            tone="destructive"
            title="Could not read tokens"
            message={tokens.error.message}
          />
        ) : null}
        {tokens.data?.length === 0 ? (
          <Text variant="footnote" tone="secondary">
            No unused tokens
          </Text>
        ) : null}
        {tokens.data?.map((token) => (
          <View style={styles.card} key={token.tokenId}>
            <Text>
              {token.targetRunnerId
                ? `Recover ${runners.find((machine) => machine.runnerId === token.targetRunnerId)?.displayName ?? token.targetRunnerId}`
                : "New runner"}
            </Text>
            <Text variant="monoSmall" selectable>
              {token.tokenId}
            </Text>
            <Text variant="footnote" tone="secondary">
              Expires at {new Date(token.expiresAtMs).toLocaleString()}
            </Text>
            <Button
              label="Revoke token"
              command
              variant="outline"
              size="sm"
              disabled={pending}
              onPress={() => change.mutate({ kind: "revokeToken", tokenId: token.tokenId })}
            />
          </View>
        ))}
      </SettingsSection>
    </>
  );
}
const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.desktop.card,
    borderColor: theme.desktop.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg,
    padding: theme.space.md,
    gap: theme.space.sm,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.space.sm },
}));

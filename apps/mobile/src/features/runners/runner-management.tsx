import type { DisplayRunner } from "@openducktor/core";
import { type RunnerForgetPreview, runnerNameSchema } from "@openducktor/contracts";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import {
  type RunnerManagement as Manage,
  runnerForgetPreviewQueryOptions,
  runnerForgetWarning,
  runnerRevocationWarning,
} from "@openducktor/frontend-core/queries/runner-management";
import {
  runnerCaption,
  runnerDetails,
  runnerStatusLabel,
} from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerIcon } from "./runner-field";
import { EditorSheet } from "./editor-sheet";
import { ReconnectGuide } from "./runner-problem";
import { tokenExpiry } from "./runner-registration-sheet";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { TextField } from "@/ui/fields";
import { ActionMenu, type ActionMenuItem } from "@/ui/action-menu";
import { IconButton } from "@/ui/icon-button";
import { DividedCard, SettingsIconTile, SettingsRow, SettingsSection } from "@/ui/settings-layout";
import { Callout } from "@/ui/callout";
import { useConfirm } from "@/ui/confirm-dialog";
import { blurFocusedField } from "@/ui/keyboard-dismiss";

/** The dot of the icon says that a runner is online, so only a problem gets its word. */
function MachineProblem({ machine }: { machine: DisplayRunner }) {
  const { status } = machine;
  if (status === "online") return null;
  return (
    <Text variant="footnote" weight="medium" tone={status === "revoked" ? "red" : "amber"}>
      {runnerStatusLabel(machine)}
    </Text>
  );
}

function ChangeError({ change }: { change: Manage["change"] }) {
  return change.error ? (
    <Callout tone="destructive" title="The change did not finish" message={change.error.message} />
  ) : null;
}

function RunnerMenu({
  machine,
  change,
  busy,
}: {
  machine: DisplayRunner;
  change: Manage["change"];
  busy: boolean;
}) {
  const confirm = useConfirm();
  const { copyText } = useClipboardCopy();
  const { displayName, registeredName, runnerId, kind, status } = machine;
  const [name, setName] = useState<string | null>(null);
  const validation = runnerNameSchema.safeParse(name);
  const cancel = () => {
    change.reset();
    setName(null);
  };
  const revoke = async () => {
    if (
      await confirm({
        title: `Revoke access for ${displayName}?`,
        message: runnerRevocationWarning,
        confirmLabel: "Revoke runner",
        destructive: true,
        icon: "unplug",
      })
    )
      change.mutate({ kind: "revoke", runnerId });
  };
  const actions: ActionMenuItem[] = [
    { id: "rename", title: "Rename", icon: "pencil" },
    { id: "copy", title: "Copy runner ID", icon: "copy" },
  ];
  if (kind === "remote" && status !== "revoked")
    actions.push({
      id: "revoke",
      title: "Revoke access",
      icon: "unplug",
      destructive: true,
      command: true,
    });
  return (
    <>
      <ActionMenu
        title={displayName}
        items={actions}
        disabled={busy}
        onSelect={(id) => {
          if (id === "rename") {
            change.reset();
            setName(registeredName);
          }
          if (id === "copy")
            void copyText(runnerId, {
              copied: "Runner ID copied.",
              failed: "The runner ID was not copied.",
            });
          if (id === "revoke") void revoke();
        }}
      >
        <IconButton
          icon="more"
          accessibilityLabel={`Manage ${displayName}`}
          disabled={busy}
          onPress={() => {}}
        />
      </ActionMenu>
      <EditorSheet
        visible={name !== null}
        title="Rename runner"
        saving={change.isPending}
        saveLabel="Save name"
        error={change.error?.message}
        onSave={
          validation.success && validation.data !== registeredName
            ? () =>
                change.mutate(
                  { kind: "rename", runnerId, displayName: validation.data },
                  { onSuccess: () => setName(null) },
                )
            : null
        }
        onCancel={cancel}
      >
        <TextField
          label="Runner name"
          value={name ?? ""}
          onChangeText={setName}
          maxLength={128}
          editable={!change.isPending}
          autoCorrect={false}
        />
      </EditorSheet>
    </>
  );
}

/** Counts the affected records first, so that the confirmation can state them. */
function useForgetRunner({ runnerId, displayName }: DisplayRunner, change: Manage["change"]) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const count = useSingleFlightMutation({
    mutationFn: () => client.fetchQuery(runnerForgetPreviewQueryOptions(runnerId)),
  });
  const ask = async (preview: RunnerForgetPreview) => {
    if (
      await confirm({
        title: `Forget ${displayName}?`,
        message: `${runnerForgetWarning.affected(preview)}\n\n${runnerForgetWarning.consequence}`,
        confirmLabel: "Forget runner",
        destructive: true,
        icon: "trash-2",
      })
    )
      change.mutate({ kind: "forget", runnerId });
  };
  return {
    error: count.error,
    pending: count.isPending,
    forget: () => {
      change.reset();
      count.mutate(undefined, { onSuccess: (preview) => void ask(preview) });
    },
  };
}

export function RunnerDetails({
  machine,
  manage,
  busy,
}: {
  machine: DisplayRunner;
  manage: Manage;
  busy: boolean;
}) {
  const { change } = manage;
  const removal = useForgetRunner(machine, change);
  const requesting = (kind: "token" | "forget") =>
    change.isPending && change.variables.kind === kind;
  const { runnerId, status, reason } = machine;
  return (
    <>
      <DividedCard>
        <SettingsRow
          title="Connection"
          description={runnerDetails(machine)}
          leading={
            <SettingsIconTile>
              <RunnerIcon status={status} size={18} />
            </SettingsIconTile>
          }
          trailing={
            <>
              <MachineProblem machine={machine} />
              <RunnerMenu machine={machine} change={change} busy={busy || change.isPending} />
            </>
          }
        />
      </DividedCard>
      {change.variables?.kind !== "rename" && <ChangeError change={change} />}
      {removal.error && (
        <Callout
          tone="destructive"
          title="Could not count the affected work"
          message={removal.error.message}
        />
      )}
      {status === "revoked" ? (
        <Callout
          tone="warning"
          title="Access revoked"
          message="Reconnect with the original profile to recover this runner’s tasks and history. If the computer is lost, forget the runner to free them."
          action={
            <>
              <Button
                icon="key-round"
                label="Reconnect"
                command
                loading={requesting("token")}
                disabled={busy || change.isPending || removal.pending}
                onPress={() => change.mutate({ kind: "token", runnerId })}
              />
              <Button
                icon="trash-2"
                label="Forget runner"
                variant="destructive"
                command
                loading={removal.pending || requesting("forget")}
                disabled={busy || change.isPending}
                onPress={removal.forget}
              />
            </>
          }
        />
      ) : (
        <>
          <ReconnectGuide runner={machine} />
          {reason && <Callout tone="warning" message={reason} />}
        </>
      )}
    </>
  );
}

function PendingConnections({ manage }: { manage: Manage }) {
  const { list, tokens, change } = manage;
  if (!tokens.error && !tokens.data?.length) return null;
  return (
    <SettingsSection
      title="Pending connections"
      trailing={
        <IconButton
          icon="refresh"
          accessibilityLabel="Refresh pending connections"
          disabled={change.isPending || tokens.isFetching}
          onPress={() => void tokens.refetch()}
        />
      }
    >
      {tokens.error && (
        <Callout tone="destructive" title="Could not read tokens" message={tokens.error.message} />
      )}
      <DividedCard>
        {tokens.data?.map((token) => {
          const runner = list.data?.runners.find((row) => row.runnerId === token.targetRunnerId);
          return (
            <SettingsRow
              key={token.tokenId}
              title={
                token.targetRunnerId
                  ? `Reconnect ${runner?.displayName ?? token.targetRunnerId}`
                  : "New runner"
              }
              description={tokenExpiry(token.expiresAtMs)}
              leading={<SettingsIconTile icon="clock" />}
              trailing={
                <Button
                  icon="unlink"
                  label="Revoke token"
                  command
                  variant="outline"
                  size="sm"
                  disabled={change.isPending}
                  onPress={() => change.mutate({ kind: "revokeToken", tokenId: token.tokenId })}
                />
              }
            >
              <Text variant="monoSmall" selectable>
                {token.tokenId}
              </Text>
            </SettingsRow>
          );
        })}
      </DividedCard>
    </SettingsSection>
  );
}

export function RunnerList({
  manage,
  onOpen,
  busy,
}: {
  manage: Manage;
  onOpen: (id: string) => void;
  busy: boolean;
}) {
  const { list, change } = manage;
  const runners = list.data?.runners ?? [];
  return (
    <>
      <Button
        label="Connect runner"
        icon="plus"
        command
        fill
        loading={change.isPending && change.variables.kind === "token"}
        disabled={!list.isSuccess || change.isPending || busy}
        onPress={() => {
          blurFocusedField();
          change.mutate({ kind: "token" });
        }}
      />
      <ChangeError change={change} />
      {runners.length > 0 && (
        <DividedCard>
          {runners.map((machine) => (
            <SettingsRow
              key={machine.runnerId}
              title={machine.displayName}
              description={runnerDetails(machine)}
              leading={
                <SettingsIconTile>
                  <RunnerIcon status={machine.status} size={18} />
                </SettingsIconTile>
              }
              trailing={<MachineProblem machine={machine} />}
              accessibilityLabel={runnerCaption(machine)}
              accessibilityHint="Open repositories and settings on this computer."
              onPress={busy || change.isPending ? undefined : () => onOpen(machine.runnerId)}
            />
          ))}
        </DividedCard>
      )}
      <PendingConnections manage={manage} />
    </>
  );
}

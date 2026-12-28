import {
  type MachineEdits,
  type RepoSharedSettingsReview,
  workspaceEnvironmentSchema,
} from "@openducktor/contracts";
import {
  checkoutSource,
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { isOutcomeUnknown } from "@openducktor/frontend-core/lib/command-outcome";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { SegmentedControl, TextField } from "@/ui/fields";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { DividedCard, SettingsRow } from "@/ui/settings-layout";
import { Text } from "@/ui/text";
import { ClearSetting, EditorSheet } from "./editor-sheet";

type Target =
  | { kind: "server"; workspaceId: string; values: Record<string, string> }
  | {
      kind: "runner";
      scope: WorkspaceCheckoutRef;
      review: RepoSharedSettingsReview;
      displayName: string;
    };

type VariablesEdit = NonNullable<MachineEdits["environment"]>;
type Draft = { name: string; value: string; existing: boolean };

function variableError(values: Record<string, string>, { name, value, existing }: Draft) {
  const key = name.trim();
  return {
    name:
      !existing && Object.hasOwn(values, key)
        ? "This variable already exists. Edit it in the list."
        : workspaceEnvironmentSchema.keyType.safeParse(key).error?.issues[0]?.message,
    value: workspaceEnvironmentSchema.valueType.safeParse(value).error?.issues[0]?.message,
  };
}

function VariableList({
  target,
  values,
  disabled,
  onEdit,
}: {
  target: Target;
  values: Record<string, string>;
  disabled: boolean;
  onEdit: (draft: Draft) => void;
}) {
  const entries = Object.entries(values);
  if (!entries.length) return null;
  return (
    <DividedCard>
      {entries.map(([name, value]) => (
        <SettingsRow
          key={name}
          title={name}
          description={
            target.kind === "runner" ? checkoutSource(target.review, "environment", name) : null
          }
          detail={
            <Text variant="monoSmall" tone="tertiary" numberOfLines={2}>
              {value || '""'}
            </Text>
          }
          onPress={disabled ? undefined : () => onEdit({ name, value, existing: true })}
        />
      ))}
    </DividedCard>
  );
}

function variableSettings(target: Target) {
  if (target.kind === "server")
    return {
      description: "Workspace default. Do not enter secrets.",
      values: target.values,
      saved: target.values,
      clearLabel: "Remove",
    } as const;
  return {
    description: `Applies only to ${target.displayName}. Do not enter secrets.`,
    values: target.review.effective.environment,
    saved: target.review.overrides.environment ?? {},
    clearLabel: "Reset",
  } as const;
}

const scopes = [
  { value: "runner", label: "This runner" },
  { value: "server", label: "Workspace" },
] as const;

export function WorkspaceVariables({
  server,
  runner,
  disabled,
}: {
  server: Extract<Target, { kind: "server" }>;
  runner: Extract<Target, { kind: "runner" }> | null;
  disabled: boolean;
}) {
  const [folder, setFolder] = useState(runner?.scope.repoPath ?? null);
  const target = folder === null ? server : runner;
  const edit = useSaveWorkspaceSetting();
  const [draft, setDraft] = useState<Draft | null>(null);
  if (!target || (target.kind === "runner" && target.scope.repoPath !== folder)) {
    return (
      <Callout
        tone="warning"
        title="Folder unavailable"
        message="Reconnect the computer to edit variables for this folder."
      />
    );
  }
  const { description, values, saved, clearLabel } = variableSettings(target);
  const invalid = draft && variableError(values, draft);
  const key = draft?.name.trim();
  const busy = disabled || edit.isPending;
  const cancel = () => {
    edit.reset();
    setDraft(null);
  };
  const save = (environment: VariablesEdit) => {
    edit.mutate(
      target.kind === "runner"
        ? { scope: target.scope, overrides: { environment } }
        : { workspaceId: target.workspaceId, environment },
      { onSuccess: () => setDraft(null) },
    );
  };
  return (
    <View style={styles.group}>
      {runner && (
        <SegmentedControl
          label="Apply to"
          options={scopes}
          value={target.kind}
          onChange={(next) => {
            edit.reset();
            setFolder(next === "runner" ? runner.scope.repoPath : null);
          }}
          disabled={busy}
        />
      )}
      <VariableList target={target} values={values} disabled={busy} onEdit={setDraft} />
      <Button
        label="Add variable"
        icon="plus"
        variant="outline"
        disabled={busy}
        onPress={() => setDraft({ name: "", value: "", existing: false })}
      />
      <EditorSheet
        visible={draft !== null}
        title={draft?.existing ? "Edit variable" : "Add variable"}
        description={description}
        saving={edit.isPending}
        saveLabel="Save variable"
        error={
          edit.error &&
          (isOutcomeUnknown(edit.error)
            ? "Reconnect and check the saved value before trying again."
            : edit.error.message)
        }
        onSave={
          draft && key && !busy && !invalid?.name && !invalid?.value
            ? () => save({ [key]: { type: "set", value: draft.value } })
            : null
        }
        onCancel={cancel}
      >
        {draft && (
          <>
            <TextField
              label="Variable name"
              value={draft.name}
              onChangeText={(name) => setDraft({ ...draft, name })}
              mono
              editable={!busy && !draft.existing}
              placeholder="BUILD_DIR"
              error={(key && invalid?.name) || null}
            />
            <TextField
              label="Value"
              value={draft.value}
              onChangeText={(value) => setDraft({ ...draft, value })}
              mono
              multiline
              editable={!busy}
              error={invalid?.value ?? null}
              hint="Leave blank to save an empty value."
            />
            {draft.existing && Object.hasOwn(saved, draft.name) && (
              <ClearSetting
                label={clearLabel}
                disabled={busy}
                onPress={() => save({ [draft.name]: { type: "clear" } })}
              />
            )}
          </>
        )}
      </EditorSheet>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: { gap: theme.space.lg },
}));

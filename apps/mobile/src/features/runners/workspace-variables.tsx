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
import { DividedCard, SettingsRow, SettingsSection } from "@/ui/settings-layout";
import { Text } from "@/ui/text";
import { OverrideEditor } from "./override-editor";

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

function VariableEditor({
  draft,
  onChange,
  values,
  busy,
  saving,
  removeLabel,
  save,
  cancel,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  values: Record<string, string>;
  busy: boolean;
  saving: boolean;
  removeLabel: string | null;
  save: (environment: VariablesEdit) => void;
  cancel: () => void;
}) {
  const { name, value, existing } = draft;
  const key = name.trim();
  const nameError =
    !existing && Object.hasOwn(values, key)
      ? "This variable already exists. Edit it in the list."
      : workspaceEnvironmentSchema.keyType.safeParse(key).error?.issues[0]?.message;
  const valueError =
    workspaceEnvironmentSchema.valueType.safeParse(value).error?.issues[0]?.message;
  return (
    <OverrideEditor
      disabled={busy}
      saving={saving}
      saveLabel="Save variable"
      onSave={
        key && !nameError && !valueError ? () => save({ [key]: { type: "set", value } }) : undefined
      }
      onCancel={cancel}
      clearLabel={removeLabel ?? "Reset"}
      onClear={removeLabel ? () => save({ [name]: { type: "clear" } }) : undefined}
    >
      {existing ? (
        <Text variant="monoSmall" selectable>
          {name}
        </Text>
      ) : (
        <TextField
          label="Variable name"
          value={name}
          onChangeText={(name) => onChange({ ...draft, name })}
          mono
          editable={!busy}
          placeholder="BUILD_DIR"
          error={(key && nameError) || null}
        />
      )}
      <TextField
        label="Value"
        value={value}
        onChangeText={(value) => onChange({ ...draft, value })}
        mono
        multiline
        editable={!busy}
        error={valueError ?? null}
        hint="Do not enter secrets. A blank value sets an empty string."
      />
    </OverrideEditor>
  );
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
  return (
    <>
      {entries.length > 0 && (
        <DividedCard>
          {entries.map(([name, value]) => (
            <SettingsRow
              key={name}
              title={name}
              accessibilityHint={`Edit the value of ${name}.`}
              description={
                target.kind === "runner" ? checkoutSource(target.review, "environment", name) : null
              }
              detail={
                <Text variant="monoSmall" tone="secondary" numberOfLines={2}>
                  {value || '""'}
                </Text>
              }
              onPress={disabled ? undefined : () => onEdit({ name, value, existing: true })}
            />
          ))}
        </DividedCard>
      )}
      <Button
        label="Add variable"
        icon="plus"
        variant="outline"
        disabled={disabled}
        onPress={() => onEdit({ name: "", value: "", existing: false })}
      />
    </>
  );
}

function variableSettings(target: Target, name?: string) {
  if (target.kind === "server")
    return {
      title: "Workspace defaults",
      description:
        "New terminals, repository actions and cleanup commands use these defaults unless a computer has its own value.",
      values: target.values,
      removeLabel: name && Object.hasOwn(target.values, name) ? "Remove variable" : null,
    };
  return {
    title: `Only on ${target.displayName}`,
    description:
      "New terminals, repository actions and cleanup commands use these values. Reset a value to use the workspace default.",
    values: target.review.effective.environment,
    removeLabel:
      name && Object.hasOwn(target.review.overrides.environment ?? {}, name) ? "Reset" : null,
  };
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
  const { title, description, values, removeLabel } = variableSettings(
    target,
    draft?.existing ? draft.name : undefined,
  );
  const busy = disabled || edit.isPending;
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
          disabled={busy || draft !== null}
        />
      )}
      <SettingsSection title={title} description={description}>
        {draft ? (
          <VariableEditor
            draft={draft}
            onChange={setDraft}
            values={values}
            busy={busy}
            saving={edit.isPending}
            save={save}
            removeLabel={removeLabel}
            cancel={() => {
              edit.reset();
              setDraft(null);
            }}
          />
        ) : (
          <VariableList target={target} values={values} disabled={busy} onEdit={setDraft} />
        )}
      </SettingsSection>
      {edit.error ? (
        <Callout
          tone="destructive"
          title="Could not confirm the change"
          message={
            isOutcomeUnknown(edit.error)
              ? "Reconnect and check the saved value before trying again."
              : edit.error.message
          }
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: { gap: theme.space.lg },
}));

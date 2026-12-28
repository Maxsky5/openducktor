import {
  type MachineEdits,
  type RepoSharedSettingsReview,
  workspaceEnvironmentSchema,
} from "@openducktor/contracts";
import {
  checkoutSource,
  useSaveWorkspaceOverride,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { isOutcomeUnknown } from "@openducktor/frontend-core/lib/command-outcome";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { TextField } from "@/ui/fields";
import { FormBody } from "@/ui/form-rows";
import { SettingsSection } from "@/ui/settings-layout";
import { Text } from "@/ui/text";

type Target =
  | { kind: "server"; workspaceId: string; values: Record<string, string> }
  | { kind: "runner"; scope: WorkspaceCheckoutRef; review: RepoSharedSettingsReview };

type VariablesEdit = NonNullable<MachineEdits["environment"]>;
type Draft = { name: string; value: string };

function VariableEditor({
  initial,
  kind,
  busy,
  saving,
  save,
  cancel,
}: {
  initial: Draft;
  kind: Target["kind"];
  busy: boolean;
  saving: boolean;
  save: (environment: VariablesEdit) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [value, setValue] = useState(initial.value);
  const key = name.trim();
  const nameError = workspaceEnvironmentSchema.keyType.safeParse(key).error?.issues[0]?.message;
  const valueError =
    workspaceEnvironmentSchema.valueType.safeParse(value).error?.issues[0]?.message;
  return (
    <FormBody>
      {initial.name ? (
        <Text variant="monoSmall" selectable>
          {initial.name}
        </Text>
      ) : (
        <TextField
          label="Variable name"
          value={name}
          onChangeText={setName}
          mono
          editable={!busy}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="BUILD_DIR"
          error={(key && nameError) || null}
        />
      )}
      <TextField
        label="Value"
        value={value}
        onChangeText={setValue}
        mono
        multiline
        editable={!busy}
        autoCorrect={false}
        autoCapitalize="none"
        error={valueError ?? null}
        hint="Use non-secret values. A blank value sets an empty string. Clear an override to inherit its value."
      />
      <Button
        label={`Save ${kind} variable`}
        command
        loading={saving}
        disabled={busy || !key || !!nameError || !!valueError}
        onPress={() => save({ [key]: { type: "set", value } })}
      />
      <Button label="Cancel" size="sm" variant="plain" disabled={busy} onPress={cancel} />
    </FormBody>
  );
}

function variableSettings(target: Target) {
  if (target.kind === "server") return { values: target.values, overrides: target.values };
  return {
    values: target.review.effective.environment,
    overrides: target.review.overrides.environment ?? {},
  };
}

export function WorkspaceVariables({ target, disabled }: { target: Target; disabled: boolean }) {
  const edit = useSaveWorkspaceOverride();
  const [draft, setDraft] = useState<Draft | null>(null);
  const { values, overrides } = variableSettings(target);
  const busy = disabled || edit.isPending;
  const save = (environment: VariablesEdit) => {
    edit.mutate(
      target.kind === "runner"
        ? { scope: target.scope, overrides: { environment } }
        : { workspaceId: target.workspaceId, environment },
      { onSuccess: () => setDraft(null) },
    );
  };
  const request = edit.variables;
  const changes =
    request && ("scope" in request ? request.overrides.environment : request.environment);
  const editor = draft && (
    <VariableEditor
      key={draft.name}
      initial={draft}
      kind={target.kind}
      busy={busy}
      saving={edit.isPending}
      save={save}
      cancel={() => {
        edit.reset();
        setDraft(null);
      }}
    />
  );
  const inline = draft?.name && Object.hasOwn(values, draft.name);
  return (
    <SettingsSection
      title={target.kind === "server" ? "Server variables" : "Runner variables"}
      description={
        target.kind === "server"
          ? "These values apply to all checkouts of this workspace. Runner overrides take priority."
          : "These values apply to new terminals, repository actions and removal hooks on this runner."
      }
    >
      {Object.entries(values).map(([variable, saved]) =>
        draft?.name === variable ? (
          editor
        ) : (
          <FormBody key={variable}>
            <Text variant="monoSmall" selectable>
              {variable}={saved || '""'}
            </Text>
            {target.kind === "runner" ? (
              <Text variant="footnote" tone="secondary">
                {checkoutSource(target.review, "environment", variable)}
              </Text>
            ) : null}
            <Button
              label={`Edit ${variable}`}
              accessibilityLabel={`Edit ${variable} on the ${target.kind}`}
              disabled={busy || draft !== null}
              size="sm"
              variant="outline"
              onPress={() => setDraft({ name: variable, value: saved })}
            />
            {Object.hasOwn(overrides, variable) ? (
              <Button
                label={target.kind === "server" ? "Clear server value" : "Clear runner override"}
                accessibilityLabel={`Clear ${variable} on the ${target.kind}`}
                command
                loading={edit.isPending && changes?.[variable]?.type === "clear"}
                disabled={busy || draft !== null}
                size="sm"
                variant="plain"
                onPress={() => save({ [variable]: { type: "clear" } })}
              />
            ) : null}
          </FormBody>
        ),
      )}
      {draft && !inline ? (
        editor
      ) : (
        <Button
          label={`Add ${target.kind} variable`}
          variant="outline"
          disabled={busy || draft !== null}
          onPress={() => setDraft({ name: "", value: "" })}
        />
      )}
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
    </SettingsSection>
  );
}

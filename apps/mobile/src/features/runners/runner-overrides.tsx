import {
  type RepoAction,
  type RepoSharedSettingsReview,
  repoActionSchema,
} from "@openducktor/contracts";
import {
  checkoutSource,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useSaveWorkspaceOverride,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { TextField, SwitchRow } from "@/ui/fields";
import { FormBody } from "@/ui/form-rows";
import { SettingsSection } from "@/ui/settings-layout";
import { Text } from "@/ui/text";
import { WorkspaceVariables } from "./workspace-variables";

type Review = RepoSharedSettingsReview;
type Controls = {
  disabled: boolean;
  review: Review;
  save: SaveOverride;
};

function OverrideList({ name, review, disabled, save }: Controls & { name: ListOverride }) {
  const list = useCheckoutListOverride(review, name, save);
  return (
    <FormBody>
      <TextField
        label={
          name === "beforeWorktreeRemoval"
            ? "Commands before worktree removal"
            : "Files to copy to worktrees"
        }
        value={list.value}
        onChangeText={list.setDraft}
        mono
        multiline
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        hint={`${checkoutSource(review, name)}. One entry per line. A blank list runs or copies nothing.`}
      />
      <Button
        label="Save list on runner"
        command
        disabled={disabled || !list.canSave}
        variant="outline"
        size="sm"
        onPress={list.save}
      />
      {list.changed ? (
        <Button
          label="Discard edits"
          disabled={disabled}
          onPress={list.reset}
          variant="plain"
          size="sm"
        />
      ) : null}
      {list.overridden ? (
        <Button
          label="Clear override"
          command
          disabled={disabled}
          variant="plain"
          size="sm"
          onPress={list.clear}
        />
      ) : null}
    </FormBody>
  );
}

function ActionEditor({
  initial,
  disabled,
  save,
  cancel,
}: Pick<Controls, "save" | "disabled"> & { initial: RepoAction | null; cancel: () => void }) {
  const [action, setAction] = useState<RepoAction>(
    () =>
      initial ?? {
        id: crypto.randomUUID(),
        name: "",
        command: "",
        icon: "play",
        runOnWorktreeCreate: false,
        waitBeforeAgentStart: false,
      },
  );
  const checked = repoActionSchema.safeParse(action);
  return (
    <FormBody>
      <TextField
        label="Action name"
        value={action.name}
        editable={!disabled}
        onChangeText={(name) => setAction({ ...action, name })}
      />
      <TextField
        label="Command"
        value={action.command}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        mono
        editable={!disabled}
        onChangeText={(command) => setAction({ ...action, command })}
      />
      <SwitchRow
        label="Run on worktree creation"
        disabled={disabled}
        value={action.runOnWorktreeCreate}
        onValueChange={(enabled) =>
          setAction({
            ...action,
            runOnWorktreeCreate: enabled,
            waitBeforeAgentStart: enabled && action.waitBeforeAgentStart,
          })
        }
      />
      {action.runOnWorktreeCreate ? (
        <SwitchRow
          label="Wait before agent start"
          value={action.waitBeforeAgentStart}
          disabled={disabled}
          onValueChange={(waitBeforeAgentStart) => setAction({ ...action, waitBeforeAgentStart })}
        />
      ) : null}
      <Button
        label="Save runner action"
        command
        disabled={disabled || !checked.success}
        onPress={() => {
          if (checked.success)
            save({ actions: [{ type: "set", id: action.id, value: checked.data }] }, cancel);
        }}
      />
      <Button label="Cancel" size="sm" variant="plain" disabled={disabled} onPress={cancel} />
    </FormBody>
  );
}

function Actions(props: Controls) {
  const { disabled, review, save } = props;
  const [editing, setEditing] = useState<RepoAction | null>();
  const cancel = () => setEditing(undefined);
  const actions = review.effective.actions;
  return (
    <SettingsSection title="Repository actions">
      {actions.items.map((action) => (
        <FormBody key={action.id}>
          <Text variant="headline">
            {action.name}
            {actions.defaultActionId === action.id ? " · Default" : ""}
          </Text>
          <Text variant="footnote" tone="secondary">
            {checkoutSource(review, "actions", action.id)}
          </Text>
          <Text variant="monoSmall" selectable>
            {action.command}
          </Text>
          {action.runOnWorktreeCreate ? (
            <Text variant="footnote">
              Runs on worktree creation.
              {action.waitBeforeAgentStart ? " The agent waits for it to finish." : ""}
            </Text>
          ) : null}
          {editing?.id === action.id ? (
            <ActionEditor initial={editing} disabled={disabled} save={save} cancel={cancel} />
          ) : (
            <>
              <Button
                label="Edit on runner"
                disabled={disabled || editing !== undefined}
                variant="outline"
                size="sm"
                onPress={() => setEditing(action)}
              />
              {review.overrides.actions?.some((entry) => entry.id === action.id) ? (
                <Button
                  label="Clear override"
                  command
                  variant="plain"
                  size="sm"
                  disabled={disabled || editing !== undefined}
                  onPress={() => save({ actions: [{ type: "clear", id: action.id }] })}
                />
              ) : null}
            </>
          )}
        </FormBody>
      ))}
      {editing === null ? (
        <ActionEditor initial={null} disabled={disabled} save={save} cancel={cancel} />
      ) : (
        <Button
          label="Add runner action"
          variant="outline"
          disabled={disabled || editing !== undefined}
          onPress={() => setEditing(null)}
        />
      )}
    </SettingsSection>
  );
}

export function RunnerOverrides({
  scope,
  review,
  refreshing,
}: {
  scope: WorkspaceCheckoutRef;
  review: Review;
  refreshing: boolean;
}) {
  const edit = useSaveWorkspaceOverride();
  const props: Controls = {
    review,
    disabled: refreshing || edit.isPending,
    save: (overrides, onSuccess) => {
      edit.mutate({ scope, overrides }, onSuccess ? { onSuccess } : undefined);
    },
  };
  return (
    <SettingsSection
      title="Runner overrides"
      description="Each change saves immediately on this runner. Runner values take priority over server settings and trusted files."
    >
      {review.blocked ? (
        <Callout
          tone="warning"
          title={review.blocked.problem.message}
          message={review.blocked.problem.nextAction}
        />
      ) : null}
      <WorkspaceVariables target={{ kind: "runner", scope, review }} disabled={props.disabled} />
      <Actions {...props} />
      <OverrideList {...props} name="beforeWorktreeRemoval" />
      <OverrideList {...props} name="worktreeCopyPaths" />
      {edit.isPending ? (
        <Text accessibilityLiveRegion="polite">Saving runner settings…</Text>
      ) : null}
      {edit.error ? (
        <Callout
          tone="destructive"
          title="Could not save this override"
          message={checkoutSetupError(edit.error)}
        />
      ) : null}
    </SettingsSection>
  );
}

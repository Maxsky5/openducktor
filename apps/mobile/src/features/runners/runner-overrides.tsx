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
  useSaveWorkspaceSetting,
} from "@openducktor/frontend-core/queries/checkout-overrides";
import { checkoutSetupError } from "@openducktor/frontend-core/workspaces/checkout-setup";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { TextField } from "@/ui/fields";
import {
  DividedCard,
  SettingsIconTile,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@/ui/settings-layout";
import { OverrideEditor } from "./override-editor";
import { Text } from "@/ui/text";

type Review = RepoSharedSettingsReview;
type OverrideField = ListOverride | "actions";

type Controls = {
  resetError: (field: OverrideField) => void;
  disabled: boolean;
  review: Review;
  save: SaveOverride;
};

const listLabels = {
  beforeWorktreeRemoval: {
    title: "Before worktree removal",
    icon: "terminal",
    empty: "No commands",
    label: "Commands",
    hint: "One command per line. Leave blank to run no commands.",
  },
  worktreeCopyPaths: {
    title: "Files to copy to worktrees",
    icon: "copy",
    empty: "No files",
    label: "File paths",
    hint: "One path per line. Leave blank to copy no files.",
  },
} as const;

function OverrideList({
  name,
  review,
  disabled,
  save,
  resetError,
}: Controls & { name: ListOverride }) {
  const list = useCheckoutListOverride(review, name, save);
  const { title, icon, empty, label, hint } = listLabels[name];
  const source = checkoutSource(review, name);
  if (!list.changed) {
    return (
      <SettingsRow
        title={title}
        leading={<SettingsIconTile icon={icon} />}
        description={list.value ? source : `${source} · ${empty}`}
        detail={
          list.value ? (
            <Text variant="monoSmall" numberOfLines={2}>
              {list.value}
            </Text>
          ) : null
        }
        onPress={disabled ? undefined : () => list.setDraft(list.value)}
        accessibilityHint={`Edit the ${label.toLowerCase()} on this runner.`}
      />
    );
  }
  return (
    <SettingsRow title={title} description={source}>
      <OverrideEditor
        disabled={disabled}
        saveLabel="Save changes"
        onSave={list.save}
        onCancel={() => {
          resetError(name);
          list.reset();
        }}
        onClear={list.overridden ? list.clear : undefined}
      >
        <TextField
          label={label}
          value={list.value}
          onChangeText={list.setDraft}
          mono
          multiline
          editable={!disabled}
          hint={hint}
        />
      </OverrideEditor>
    </SettingsRow>
  );
}

function ActionEditor({
  initial,
  disabled,
  save,
  cancel,
  review,
}: Pick<Controls, "save" | "disabled" | "review"> & {
  initial: RepoAction | null;
  cancel: () => void;
}) {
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
  const overridden = initial && review.overrides.actions?.some((entry) => entry.id === initial.id);
  return (
    <OverrideEditor
      disabled={disabled}
      saveLabel="Save action"
      onSave={
        checked.success
          ? () => save({ actions: [{ type: "set", id: action.id, value: checked.data }] }, cancel)
          : undefined
      }
      onCancel={cancel}
      onClear={
        overridden
          ? () => save({ actions: [{ type: "clear", id: initial.id }] }, cancel)
          : undefined
      }
    >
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
        mono
        editable={!disabled}
        onChangeText={(command) => setAction({ ...action, command })}
      />
      <DividedCard>
        <SettingsSwitchRow
          title="Run on worktree creation"
          description="Run this command in each new worktree."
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
          <SettingsSwitchRow
            title="Wait before agent start"
            description="Start the agent when the command finishes."
            value={action.waitBeforeAgentStart}
            disabled={disabled}
            onValueChange={(waitBeforeAgentStart) => setAction({ ...action, waitBeforeAgentStart })}
          />
        ) : null}
      </DividedCard>
    </OverrideEditor>
  );
}

function Actions(props: Controls) {
  const { disabled, review, save } = props;
  const [editing, setEditing] = useState<RepoAction | null>();
  const cancel = () => {
    props.resetError("actions");
    setEditing(undefined);
  };
  if (editing !== undefined) {
    return (
      <SettingsSection title={editing ? "Edit action" : "New action"}>
        <ActionEditor
          initial={editing}
          review={review}
          disabled={disabled}
          save={save}
          cancel={cancel}
        />
      </SettingsSection>
    );
  }
  const actions = review.effective.actions;
  return (
    <SettingsSection
      title="Repository actions"
      trailing={
        <Button
          label="Add action"
          icon="plus"
          size="sm"
          variant="plain"
          disabled={disabled}
          onPress={() => setEditing(null)}
        />
      }
    >
      {actions.items.length ? (
        <DividedCard>
          {actions.items.map((action) => (
            <SettingsRow
              key={action.id}
              title={
                actions.defaultActionId === action.id ? `${action.name} · Default` : action.name
              }
              leading={<SettingsIconTile icon="play" />}
              description={checkoutSource(review, "actions", action.id)}
              detail={
                <>
                  <Text variant="monoSmall" numberOfLines={2}>
                    {action.command}
                  </Text>
                  {action.runOnWorktreeCreate && (
                    <Text variant="footnote" tone="secondary">
                      {action.waitBeforeAgentStart
                        ? "Runs before the agent starts."
                        : "Runs on worktree creation."}
                    </Text>
                  )}
                </>
              }
              onPress={disabled ? undefined : () => setEditing(action)}
              accessibilityHint="Edit this action on this runner."
            />
          ))}
        </DividedCard>
      ) : null}
    </SettingsSection>
  );
}

export function RunnerOverrides({
  scope,
  review,
  refreshing,
  runnerName,
  unavailable,
}: {
  runnerName: string;
  unavailable: string | undefined;
  scope: WorkspaceCheckoutRef;
  review: Review;
  refreshing: boolean;
}) {
  const edit = useSaveWorkspaceSetting();
  const request = edit.variables;
  const changes = request && "overrides" in request ? request.overrides : undefined;
  const props: Controls = {
    resetError: (field) => {
      if (edit.error && changes?.[field]) edit.reset();
    },
    review,
    disabled: !!unavailable || refreshing || edit.isPending,
    save: (overrides, onSuccess) => {
      edit.mutate({ scope, overrides }, onSuccess ? { onSuccess } : undefined);
    },
  };
  const error = edit.error && (
    <Callout
      tone="destructive"
      title="Could not save changes"
      message={checkoutSetupError(edit.error)}
    />
  );
  return (
    <View style={styles.content}>
      {unavailable && <Callout tone="warning" title="Changes paused" message={unavailable} />}
      <Text variant="subhead" tone="secondary">
        Changes apply only on {runnerName}. Reset a setting to use the repository default.
      </Text>
      <Actions {...props} />
      {changes?.actions && error}
      <SettingsSection title="Worktrees">
        <DividedCard>
          <OverrideList {...props} name="beforeWorktreeRemoval" />
          <OverrideList {...props} name="worktreeCopyPaths" />
        </DividedCard>
        {(changes?.beforeWorktreeRemoval || changes?.worktreeCopyPaths) && error}
      </SettingsSection>
      {edit.isPending ? (
        <Text accessibilityLiveRegion="polite">Saving runner settings…</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.xl },
}));

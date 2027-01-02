import {
  type MachineEdits,
  type RepoAction,
  type RepoSharedSettingsReview,
  type WorkspaceRecord,
  repoActionSchema,
} from "@openducktor/contracts";
import {
  checkoutSource,
  keptActionEdits,
  type ListOverride,
  type SaveOverride,
  useCheckoutListOverride,
  useRunnerOnlyActions,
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
import { ClearSetting, EditorSheet } from "./editor-sheet";
import { Text } from "@/ui/text";

type Review = RepoSharedSettingsReview;
type Controls = {
  runnerName: string | undefined;
  resetError: () => void;
  disabled: boolean;
  saving: boolean;
  /** Why the last save did not finish. */
  error: string | null;
  review: Review;
  save: SaveOverride;
};
type ActionControls = Controls & {
  /** The default action of the workspace, as in the Scripts settings. */
  setDefault: (id: string, done: () => void) => void;
  /** Moves an action that only this runner has to the workspace. */
  giveToAllRunners: (action: RepoAction, asDefault: boolean, done: () => void) => void;
  runnerOnly: ReturnType<typeof useRunnerOnlyActions>;
};

const listLabels = {
  beforeWorktreeRemoval: {
    title: "Before worktree removal",
    icon: "terminal",
    empty: "No commands",
    label: "One command per line",
    placeholder: "bun run clean",
    hint: "Leave empty to run nothing.",
  },
  worktreeCopyPaths: {
    title: "Files to copy to worktrees",
    icon: "copy",
    empty: "No files",
    label: "One path per line",
    placeholder: "config/dev.json",
    hint: "Use paths relative to the repository. Leave empty to copy nothing.",
  },
} as const;

function OverrideList({
  name,
  review,
  disabled,
  saving,
  error,
  save,
  resetError,
  runnerName,
}: Controls & { name: ListOverride }) {
  const list = useCheckoutListOverride(review, name, save);
  const { title, icon, empty, label, placeholder, hint } = listLabels[name];
  return (
    <>
      <SettingsRow
        title={title}
        leading={<SettingsIconTile icon={icon} />}
        description={list.saved.length ? checkoutSource(review, name) : empty}
        detail={
          list.saved.length ? (
            <Text variant="monoSmall" numberOfLines={2}>
              {list.saved.join("\n")}
            </Text>
          ) : null
        }
        onPress={disabled ? undefined : () => list.setDraft(list.value)}
      />
      <EditorSheet
        visible={list.changed}
        title={title}
        {...(runnerName && { description: `Applies only to ${runnerName}.` })}
        saving={saving}
        saveLabel="Save changes"
        error={error}
        onSave={disabled ? null : list.save}
        onCancel={() => {
          resetError();
          list.reset();
        }}
      >
        <TextField
          label={label}
          value={list.value}
          onChangeText={list.setDraft}
          mono
          multiline
          editable={!disabled}
          placeholder={placeholder}
          hint={hint}
        />
        {list.overridden ? (
          <ClearSetting label="Reset" disabled={disabled} onPress={list.clear} />
        ) : list.remove ? (
          <ClearSetting label="Delete" disabled={disabled} onPress={list.remove} />
        ) : null}
      </EditorSheet>
    </>
  );
}

type PlaceControls = Pick<
  ActionControls,
  "save" | "setDefault" | "giveToAllRunners" | "runnerOnly" | "disabled" | "review"
>;

/** The place of an action that the upgrade kept on this runner, and the default choice. */
function ActionPlace({
  action,
  review,
  disabled,
  save,
  setDefault,
  giveToAllRunners,
  runnerOnly,
  done,
}: PlaceControls & {
  action: RepoAction;
  done: () => void;
}) {
  const { id } = action;
  const kept = keptActionEdits(review, id);
  const isDefault = review.effective.actions.defaultActionId === id;
  const isRunnerOnly = runnerOnly.isRunnerOnly(id);
  const rows = [
    ...(isDefault || runnerOnly.unknown
      ? []
      : isRunnerOnly
        ? [
            {
              title: "Use on all runners and set as default",
              icon: "star" as const,
              run: () => giveToAllRunners(action, true, done),
            },
          ]
        : [{ title: "Set as default", icon: "star" as const, run: () => setDefault(id, done) }]),
    ...(isRunnerOnly
      ? [
          {
            title: "Use on all runners",
            icon: "share" as const,
            run: () => giveToAllRunners(action, false, done),
          },
        ]
      : []),
    ...(kept?.up
      ? [{ title: "Move up", icon: "arrow-up" as const, run: () => save(kept.up!, done) }]
      : []),
    ...(kept?.down
      ? [{ title: "Move down", icon: "arrow-down" as const, run: () => save(kept.down!, done) }]
      : []),
  ];
  if (!rows.length) return null;
  return (
    <DividedCard>
      {rows.map(({ title, icon, run }) => (
        <SettingsRow
          key={title}
          title={title}
          leading={<SettingsIconTile icon={icon} />}
          onPress={disabled ? undefined : run}
        />
      ))}
    </DividedCard>
  );
}

type ActionDraft = { initial: RepoAction | null; action: RepoAction };

const newAction = (): RepoAction => ({
  id: crypto.randomUUID(),
  name: "",
  command: "",
  icon: "play",
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});

function ActionEditor({
  draft: { initial, action },
  onChange,
  close,
  ...place
}: PlaceControls & {
  draft: ActionDraft;
  onChange: (action: RepoAction) => void;
  close: () => void;
}) {
  const { disabled, save, review } = place;
  const overridden = initial && review.overrides.actions?.some((entry) => entry.id === initial.id);
  const kept = initial && !overridden ? keptActionEdits(review, initial.id) : null;
  const clear: MachineEdits | undefined = overridden
    ? { actions: [{ type: "clear", id: initial.id }] }
    : kept?.remove;
  return (
    <>
      <TextField
        label="Name"
        placeholder="Test"
        value={action.name}
        editable={!disabled}
        onChangeText={(name) => onChange({ ...action, name })}
      />
      <TextField
        label="Command"
        placeholder="bun test"
        value={action.command}
        multiline
        mono
        editable={!disabled}
        onChangeText={(command) => onChange({ ...action, command })}
      />
      <DividedCard>
        <SettingsSwitchRow
          title="Run on worktree creation"
          description="Run this command in each new worktree."
          disabled={disabled}
          value={action.runOnWorktreeCreate}
          onValueChange={(enabled) =>
            onChange({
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
            onValueChange={(waitBeforeAgentStart) => onChange({ ...action, waitBeforeAgentStart })}
          />
        ) : null}
      </DividedCard>
      {initial && <ActionPlace {...place} action={initial} done={close} />}
      {clear && (
        <ClearSetting
          label={kept ? "Delete" : "Reset"}
          disabled={disabled}
          onPress={() => save(clear, close)}
        />
      )}
    </>
  );
}

function Actions(props: ActionControls) {
  const { disabled, review, runnerName, saving, error, save, resetError } = props;
  const [draft, setDraft] = useState<ActionDraft | null>(null);
  const checked = repoActionSchema.safeParse(draft?.action);
  const close = () => {
    resetError();
    setDraft(null);
  };
  const actions = review.effective.actions;
  return (
    <SettingsSection
      title="Repository actions"
      trailing={
        <Button
          label="Add action"
          icon="plus"
          size="sm"
          variant="outline"
          disabled={disabled}
          onPress={() => setDraft({ initial: null, action: newAction() })}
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
                    <Text variant="footnote" tone="tertiary">
                      {action.waitBeforeAgentStart
                        ? "Runs before the agent starts."
                        : "Runs on worktree creation."}
                    </Text>
                  )}
                </>
              }
              onPress={disabled ? undefined : () => setDraft({ initial: action, action })}
            />
          ))}
        </DividedCard>
      ) : null}
      <EditorSheet
        visible={draft !== null}
        title={draft?.initial ? "Edit action" : "Add action"}
        {...(runnerName && { description: `Applies only to ${runnerName}.` })}
        saving={saving}
        saveLabel="Save action"
        error={error}
        onSave={
          checked.success && !disabled
            ? () =>
                save(
                  { actions: [{ type: "set", id: checked.data.id, value: checked.data }] },
                  close,
                )
            : null
        }
        onCancel={close}
      >
        {draft && (
          <ActionEditor
            draft={draft}
            onChange={(action) => setDraft({ ...draft, action })}
            close={close}
            disabled={disabled}
            save={save}
            review={review}
            setDefault={props.setDefault}
            giveToAllRunners={props.giveToAllRunners}
            runnerOnly={props.runnerOnly}
          />
        )}
      </EditorSheet>
    </SettingsSection>
  );
}

export function RunnerOverrides({
  scope,
  review,
  refreshing,
  runnerName,
  unavailable,
  workspace,
}: {
  workspace: Pick<WorkspaceRecord, "checkouts">;
  runnerName: string | undefined;
  unavailable: string | undefined;
  scope: WorkspaceCheckoutRef;
  review: Review;
  refreshing: boolean;
}) {
  const edit = useSaveWorkspaceSetting();
  const runnerOnly = useRunnerOnlyActions(review, workspace);
  const props: Controls = {
    runnerName,
    resetError: edit.reset,
    review,
    disabled: !!unavailable || refreshing || edit.isPending,
    saving: edit.isPending,
    error: edit.error ? checkoutSetupError(edit.error) : (runnerOnly.error?.message ?? null),
    save: (overrides, onSuccess) => {
      edit.mutate({ scope, overrides }, onSuccess ? { onSuccess } : undefined);
    },
  };
  return (
    <View style={styles.content}>
      {unavailable && <Callout tone="warning" title="Changes paused" message={unavailable} />}
      <Actions
        {...props}
        setDefault={(defaultActionId, onSuccess) =>
          edit.mutate({ workspaceId: scope.workspaceId, defaultActionId }, { onSuccess })
        }
        giveToAllRunners={(action, asDefault, onSuccess) =>
          edit.mutate({ scope, move: { review, action, asDefault } }, { onSuccess })
        }
        runnerOnly={runnerOnly}
      />
      <SettingsSection title="Worktrees">
        <DividedCard>
          <OverrideList {...props} name="beforeWorktreeRemoval" />
          <OverrideList {...props} name="worktreeCopyPaths" />
        </DividedCard>
      </SettingsSection>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.xl },
}));

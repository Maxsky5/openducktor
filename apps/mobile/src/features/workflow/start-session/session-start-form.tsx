import { RunnerField } from "@/features/runners/runner-field";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { useSessionStartMcpState } from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import {
  type SessionStartGoalDraft,
  useSessionStartInstructionDrafts,
} from "@openducktor/frontend-core/sessions/start/use-session-start-goal-draft";
import {
  buildSessionStartConfirmDraft,
  resolveSessionStartAvailability,
  type SessionStartModalModel,
} from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import {
  sessionStartModelPlaceholder,
  sessionStartModelReadOnlyReason,
  sessionStartRuntimeProfileHelperText,
  sessionStartTargetBranchPlaceholder,
  sessionStartVariantPlaceholder,
} from "@openducktor/frontend-core/sessions/start/session-start-display";
import {
  BLANK_KICKOFF_PROMPT_ERROR,
  type SessionStartKickoffDraft,
} from "@openducktor/frontend-core/sessions/start/use-session-start-kickoff-draft";
import { useSessionStartSpeed } from "@openducktor/frontend-core/sessions/start/use-session-start-speed";
import { type ReactElement, useMemo, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { KeyboardAwareScrollViewRef } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useCommandBlocked } from "@/host-session/active-session-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { OptionPickerSheet } from "@/ui/option-picker-sheet";
import { BranchPickerSheet } from "@/features/branches/branch-picker-sheet";
import { EffortField, ModelField, SpeedField } from "@/features/model-picker/model-field";
import { modelSummary } from "@/features/model-picker/model-field-model";
import { SessionMcpFormField } from "@/features/session-mcp/session-mcp-editable-sheet";
import { motion, radius } from "@/theme/tokens";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { Touchable } from "@/ui/touchable";
import { SegmentedControl, SwitchRow, TextField } from "@/ui/fields";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { ActionForm } from "@/ui/action-form";
import type { BranchesFailure } from "../use-workspace-repo-settings";
import { FormBody, FormField, MenuSelect, SelectTrigger } from "@/ui/form-rows";
import { KickoffMessageField } from "./kickoff-message-field";
import {
  optionLabel,
  reportingChoices,
  reportingSpeed,
  startFormSections,
  startModeOptions,
} from "./start-form-model";

const NO_EDIT_REPORT = (): void => {};

function modelNotice(model: SessionStartModalModel) {
  if (model.selectedStartMode === "reuse") return null;
  if (model.selectionCatalogError)
    return (
      <Callout
        tone="destructive"
        title="Models did not load"
        message={model.selectionCatalogError}
      />
    );
  if (model.disabledModelReason)
    return <Callout tone="warning" title="Model unavailable" message={model.disabledModelReason} />;
  return null;
}

/** The read failures of a start, each with Try Again when the read can repeat. */
function StartNotices({
  model,
  branchesFailure,
}: {
  model: SessionStartModalModel;
  branchesFailure: BranchesFailure | null;
}): ReactElement | null {
  const runtimeSettingsFailed = !model.hasRuntimeSettingsSnapshot && model.runtimeSettingsError;
  const selectionNotice = modelNotice(model);
  if (
    !model.runtimeDefinitionsError &&
    !runtimeSettingsFailed &&
    !selectionNotice &&
    !model.kickoffPromptError &&
    !branchesFailure
  ) {
    return null;
  }
  return (
    <View style={styles.notices}>
      {branchesFailure ? (
        <Callout
          tone="destructive"
          title="Branches did not load"
          message={branchesFailure.message}
          action={
            <Button
              icon="refresh"
              label="Retry"
              size="sm"
              variant="gray"
              onPress={branchesFailure.retry}
            />
          }
        />
      ) : null}
      {model.runtimeDefinitionsError ? (
        <Callout
          tone="destructive"
          title="Runtimes did not load"
          message={model.runtimeDefinitionsError}
          action={
            <Button
              icon="refresh"
              label="Retry"
              size="sm"
              variant="gray"
              onPress={model.onRetryRuntimeDefinitions}
            />
          }
        />
      ) : null}
      {runtimeSettingsFailed ? (
        <Callout
          tone="destructive"
          title="Runtime settings did not load"
          message={model.runtimeSettingsError}
          action={
            <Button
              icon="refresh"
              label="Retry"
              size="sm"
              variant="gray"
              onPress={model.onRetryRuntimeSettings}
            />
          }
        />
      ) : null}
      {selectionNotice}
      {model.kickoffPromptError ? (
        <Callout
          tone="destructive"
          title="Could not load the first message"
          message={model.kickoffPromptError}
          action={
            model.onRetryKickoffPrompt ? (
              <Button
                label="Retry"
                icon="refresh"
                size="sm"
                variant="gray"
                onPress={model.onRetryKickoffPrompt}
              />
            ) : undefined
          }
        />
      ) : null}
    </View>
  );
}

/** A read that the start waits for, as the desktop status lines with a spinner. */
function LoadingLine({ label }: { label: string }): ReactElement {
  const theme = useAppTheme();
  return (
    <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator size="small" color={theme.desktop.mutedForeground} />
      <Text variant="callout" tone="tertiary">
        {label}
      </Text>
    </View>
  );
}

/** The loading line of the model field while the runtimes or their settings load. */
const modelLoadingLabel = (model: SessionStartModalModel): string | null => {
  if (model.runtimeDefinitionsError) return null;
  if (model.isRuntimeDefinitionsLoading) return "Loading agent runtimes…";
  if (!model.hasRuntimeSettingsSnapshot && model.isRuntimeSettingsLoading) {
    return "Loading runtime settings…";
  }
  return null;
};

/**
 * The session start, as the desktop start dialog on a phone: the description, the session mode,
 * the source session, the target branch, the runtime and model with its effort and speed, the
 * runtime profile, and the kickoff prompt. The footer holds Run in Background and Start Session,
 * with the reason why Start is disabled.
 */
export function SessionStartForm({
  model: shown,
  blockedReason,
  branchesFailure,
  onEdit = NO_EDIT_REPORT,
}: {
  model: SessionStartModalModel;
  blockedReason: string | null;
  /** The failed branch list read, which the target branch choice needs. */
  branchesFailure: BranchesFailure | null;
  /** Runs when the user changes a choice. */
  onEdit?: (() => void) | undefined;
}): ReactElement {
  const { selectedWorkspace } = useMobileWorkspaces();
  const selectedCheckout = useWorkspaceCheckout(selectedWorkspace, shown.runnerChoice?.runnerId);
  const model = useMemo(() => ({ ...shown, ...reportingChoices(shown, onEdit) }), [onEdit, shown]);
  const speed = useSessionStartSpeed(model);
  const { goal, kickoff } = useSessionStartInstructionDrafts(model);
  const formScroll = useRef<KeyboardAwareScrollViewRef>(null);
  const { mcpServerOverrides, setMcpServerOverrides, mcpTarget } = useSessionStartMcpState(model);
  const availability = resolveSessionStartAvailability(model, {
    kickoffInvalid: kickoff.invalid,
    goalError: goal.blockedReason,
    speedBlockedReason: speed.blockedReason,
  });

  const sections = startFormSections(model);
  const busy = model.isStarting;
  const confirmDisabled = blockedReason !== null || availability.confirmDisabled;
  const confirm = (runInBackground: boolean) => {
    if (confirmDisabled) return;
    model.onConfirm({
      runInBackground,
      ...buildSessionStartConfirmDraft({
        model,
        requiresExistingSession: availability.requiresExistingSession,
        effectiveSpeed: speed.effectiveSpeed,
        reuseSpeedChange: speed.reuseSpeedChange,
        kickoffPrompt: kickoff.value,
        goalObjective: goal.value,
        mcpServerOverrides: availability.isReuseMode ? undefined : mcpServerOverrides,
      }),
    });
  };

  const choosesTargetBranch = sections.targetBranch && model.onSelectTargetBranch !== undefined;

  return (
    <ActionForm
      scrollRef={formScroll}
      note={blockedReason ?? (model.runnerChoice?.reason ? null : availability.blockedReason)}
      secondary={
        model.allowRunInBackground ? (
          <SessionStartBackgroundButton
            model={model}
            disabled={confirmDisabled}
            onConfirm={() => confirm(true)}
          />
        ) : null
      }
      primary={
        <Button
          label={model.confirmLabel}
          icon="play"
          variant="filled"
          size="lg"
          loading={busy}
          command
          disabled={confirmDisabled}
          accessibilityHint="Starts the session and opens it."
          onPress={() => confirm(false)}
          fill
        />
      }
    >
      <StartNotices model={model} branchesFailure={choosesTargetBranch ? branchesFailure : null} />
      <FormBody>
        {model.runnerChoice ? (
          <RunnerField
            choice={model.runnerChoice}
            disabled={busy}
            onSelect={(id) => {
              onEdit();
              model.runnerChoice?.select(id);
            }}
          />
        ) : null}
        {!model.runnerChoice?.reason ? (
          <>
            <StartLocationFields model={model} sections={sections} />
            <StartModelFields
              model={model}
              availability={availability}
              speed={speed}
              onEdit={onEdit}
              showProfile={sections.profile}
            />
            {model.selectedRuntimeKind ? (
              <SessionMcpFormField
                workspace={selectedCheckout}
                runtimeKind={model.selectedRuntimeKind}
                runtimeProfileId={model.selectedModelSelection?.runtimeProfileId}
                target={mcpTarget}
                overrides={mcpServerOverrides}
                onChangeOverrides={(next) => {
                  onEdit();
                  setMcpServerOverrides(next);
                }}
                disabled={busy}
              />
            ) : null}
            {model.isKickoffPromptLoading ? <LoadingLine label="Loading first message…" /> : null}
            <GoalModeField goal={goal} busy={busy} onEdit={onEdit} />
            {kickoff.hasPrompt ? (
              <Animated.View
                entering={REVEAL_ENTERING}
                exiting={REVEAL_EXITING}
                layout={REVEAL_LAYOUT}
              >
                <KickoffPromptField
                  kickoff={kickoff}
                  busy={busy}
                  onEdit={onEdit}
                  revealEditor={(focused) => {
                    if (focused) formScroll.current?.assureFocusedInputVisible();
                    else formScroll.current?.scrollToEnd({ animated: false });
                  }}
                />
              </Animated.View>
            ) : null}
          </>
        ) : null}
      </FormBody>
    </ActionForm>
  );
}

function StartModelFields({
  model,
  availability,
  speed,
  onEdit,
  showProfile,
}: {
  model: SessionStartModalModel;
  availability: ReturnType<typeof resolveSessionStartAvailability>;
  speed: ReturnType<typeof useSessionStartSpeed>;
  onEdit: () => void;
  showProfile: boolean;
}) {
  const busy = model.isStarting;
  const modelName = modelSummary(model.modelPickerRuntimes, model.selectedModelSelection).title;
  const profileHint = sessionStartRuntimeProfileHelperText({
    runtimeProfileCount: model.runtimeProfileOptions.length,
    isReuseMode: availability.isReuseMode,
    isSelectionCatalogLoading: model.isSelectionCatalogLoading,
  });
  return (
    <>
      <RuntimeModelField model={model} reuse={availability.isReuseMode} busy={busy} />
      <EffortField
        effort={{
          options: model.variantOptions,
          value: model.selectedModelSelection?.variant,
          placeholder: sessionStartVariantPlaceholder({
            isSelectionCatalogLoading: model.isSelectionCatalogLoading,
            hasSelectedModel: model.selectedModelSelection !== null,
            supportsVariants: model.supportsVariants,
            variantCount: model.variantOptions.length,
          }),
          caption: modelName ?? "Effort",
          disabled: availability.variantDisabled,
          onSelect: model.onSelectVariant,
        }}
      />
      <SpeedField
        key={speed.control?.key}
        control={reportingSpeed(speed.control, onEdit)}
        caption={modelName ?? "Speed"}
        disabled={busy}
      />
      {showProfile ? (
        <FormField label="Agent" hint={profileHint}>
          <MenuSelect
            title="Agent"
            icon="bot"
            choices={model.runtimeProfileOptions}
            selected={model.selectedModelSelection?.profileId}
            placeholder="Select agent"
            disabled={availability.runtimeProfileDisabled}
            onSelect={model.onSelectRuntimeProfile}
          />
        </FormField>
      ) : null}
    </>
  );
}

function StartLocationFields({
  model,
  sections,
}: {
  model: SessionStartModalModel;
  sections: ReturnType<typeof startFormSections>;
}) {
  const busy = model.isStarting;
  const modes = startModeOptions(model);
  return (
    <>
      {modes.length > 0 ? (
        <FormField label="Session mode">
          <SegmentedControl
            label="Session mode"
            options={modes}
            value={model.selectedStartMode}
            onChange={model.onSelectStartMode}
            disabled={busy}
          />
        </FormField>
      ) : null}
      {sections.sourceSession ? <SourceSessionField model={model} busy={busy} /> : null}
      {sections.targetBranch && model.onSelectTargetBranch ? (
        <TargetBranchField model={model} onSelect={model.onSelectTargetBranch} busy={busy} />
      ) : null}
    </>
  );
}

function SessionStartBackgroundButton({
  model,
  disabled,
  onConfirm,
}: {
  model: SessionStartModalModel;
  disabled: boolean;
  onConfirm: () => void;
}): ReactElement {
  const submitted = model.phase.kind === "progress";
  const label = submitted
    ? "Continue in background"
    : (model.backgroundConfirmLabel ?? "Run in background");
  const blocked = useCommandBlocked(!submitted, label);
  const inactive = !submitted && (disabled || blocked);
  const hint = submitted
    ? "Keeps the session start running and closes this sheet."
    : "Starts the session and keeps this screen.";
  return (
    <Touchable
      feedback="scale"
      disabled={inactive}
      radius={radius.lg}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={blocked ? "Available when the host connection is live." : hint}
      onPress={submitted ? model.onContinueInBackground : onConfirm}
      containerStyle={styles.backgroundActionContainer}
      style={styles.backgroundAction}
    >
      <Icon name="layers" size={16} color="label" />
      <Text variant="subhead" weight="medium" style={styles.backgroundLabel}>
        {label}
      </Text>
    </Touchable>
  );
}

/** The session that a fork or a reuse starts from, with its picker. */
function SourceSessionField({
  model,
  busy,
}: {
  model: SessionStartModalModel;
  busy: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const options = model.existingSessionOptions;
  const empty = options.length === 0;
  return (
    <FormField
      label="Existing session"
      hint={empty ? "This task has no session to start from." : null}
    >
      <SelectTrigger
        value={optionLabel(options, model.selectedSourceSessionValue)}
        placeholder="Select session"
        icon="message-square"
        disabled={busy || empty}
        onPress={() => setOpen(true)}
        accessibilityLabel="Existing session"
        accessibilityHint="Opens the sessions of this task."
      />
      <OptionPickerSheet
        visible={open}
        title="Existing session"
        searchPlaceholder="Search sessions"
        choices={options.map((option) => ({
          value: option.value,
          label: option.label,
          detail: option.description ?? option.secondaryLabel ?? null,
          disabled: option.disabled,
        }))}
        selected={model.selectedSourceSessionValue}
        emptyMessage="This task has no session to start from."
        onSelect={model.onSelectSourceSessionValue}
        onClose={() => setOpen(false)}
      />
    </FormField>
  );
}

/** The branch that the Builder merges into, with its picker. */
function TargetBranchField({
  model,
  onSelect,
  busy,
}: {
  model: SessionStartModalModel;
  onSelect: (branch: string) => void;
  busy: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const branchOptions = model.targetBranchOptions ?? [];
  return (
    <FormField
      label="Target branch"
      hint="Use this branch as the merge target."
      error={model.targetBranchError}
    >
      <SelectTrigger
        value={optionLabel(branchOptions, model.selectedTargetBranch)}
        placeholder={sessionStartTargetBranchPlaceholder(branchOptions.length)}
        icon="git-branch"
        mono
        disabled={busy || branchOptions.length === 0}
        onPress={() => setOpen(true)}
        accessibilityLabel="Target branch"
        accessibilityHint="Opens the branches of the repository."
      />
      <BranchPickerSheet
        visible={open}
        title="Target branch"
        choices={branchOptions}
        selected={model.selectedTargetBranch}
        onSelect={onSelect}
        onClose={() => setOpen(false)}
      />
    </FormField>
  );
}

/** The runtime and model field, or its loading line while the runtimes or their settings load. */
function RuntimeModelField({
  model,
  reuse,
  busy,
}: {
  model: SessionStartModalModel;
  /** A reused session keeps its model. */
  reuse: boolean;
  busy: boolean;
}): ReactElement {
  const loading = modelLoadingLabel(model);
  if (loading) {
    return (
      <FormField label="Runtime and model">
        <LoadingLine label={loading} />
      </FormField>
    );
  }
  return (
    <ModelField
      runnerId={model.runnerChoice?.runnerId ?? null}
      runtimes={model.modelPickerRuntimes}
      favorites={model.favoriteState.favorites}
      selection={model.selectedModelSelection}
      placeholder={sessionStartModelPlaceholder(model.isSelectionCatalogLoading)}
      disabled={busy}
      readOnlyReason={reuse ? sessionStartModelReadOnlyReason(busy) : null}
      onChoose={model.onSelectModelPair}
    />
  );
}

/** The switch that customizes the kickoff prompt, and the prompt field while it is on. */
function KickoffPromptField({
  kickoff,
  busy,
  onEdit,
  revealEditor,
}: {
  kickoff: SessionStartKickoffDraft;
  busy: boolean;
  onEdit: () => void;
  revealEditor: (focused: boolean) => void;
}): ReactElement {
  const error = kickoff.invalid ? BLANK_KICKOFF_PROMPT_ERROR : null;
  return (
    <View style={styles.kickoff}>
      <View style={styles.switch}>
        <SwitchRow
          label="Customize first message"
          description="Replace the first message that this action sends to the agent."
          value={kickoff.enabled}
          onValueChange={(enabled) => {
            onEdit();
            kickoff.setEnabled(enabled);
          }}
          disabled={busy}
        />
      </View>
      {kickoff.enabled ? (
        <Animated.View entering={REVEAL_ENTERING} exiting={REVEAL_EXITING}>
          {kickoff.modelScope && kickoff.editor ? (
            <KickoffMessageField
              revealEditor={revealEditor}
              draft={kickoff.editor}
              scope={kickoff.modelScope}
              commitDraft={(next) => {
                onEdit();
                kickoff.setEditor(next);
              }}
              disabled={busy}
              error={error}
            />
          ) : (
            <TextField
              label="First message"
              value={kickoff.text}
              onChangeText={(text) => {
                onEdit();
                kickoff.setText(text);
              }}
              multiline
              editable={!busy}
              error={error}
              style={styles.promptInput}
            />
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

// A field that a switch shows fades in and out, and the fields under it slide to their place.
const REVEAL_ENTERING = FadeIn.duration(motion.base);
const REVEAL_EXITING = FadeOut.duration(motion.fast);
const REVEAL_LAYOUT = LinearTransition.duration(motion.base).easing(motion.easeOutCurve);

/** The Goal mode switch of a launch that offers it, and the goal field while it is on. */
function GoalModeField({
  goal,
  busy,
  onEdit,
}: {
  goal: SessionStartGoalDraft;
  busy: boolean;
  onEdit: () => void;
}): ReactElement | null {
  if (!goal.offered) return null;
  return (
    <View style={styles.kickoff}>
      <View style={styles.switch}>
        <SwitchRow
          label="Goal mode"
          description={
            goal.unavailableReason ??
            "The agent gets a goal instead of a first message, and works until the goal is met."
          }
          value={goal.enabled}
          onValueChange={(enabled) => {
            onEdit();
            goal.setEnabled(enabled);
          }}
          disabled={busy || goal.unavailableReason !== null}
        />
      </View>
      {goal.enabled ? (
        <Animated.View entering={REVEAL_ENTERING} exiting={REVEAL_EXITING} style={styles.goalField}>
          <TextField
            label="Goal"
            value={goal.text}
            onChangeText={(text) => {
              onEdit();
              goal.setText(text);
            }}
            multiline
            editable={!busy && !goal.generation.running}
            error={goal.error ?? goal.generation.error}
            style={styles.goalInput}
          />
          <Button
            label={goal.generation.running ? "Generating goal…" : "Generate goal"}
            icon="sparkles"
            variant="tinted"
            size="sm"
            loading={goal.generation.running}
            disabled={busy || goal.generation.unavailableReason !== null}
            accessibilityHint={goal.generation.unavailableReason ?? undefined}
            onPress={() => {
              onEdit();
              goal.generation.start();
            }}
          />
          {goal.generation.unavailableReason ? (
            <Text style={styles.generationNote}>{goal.generation.unavailableReason}</Text>
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  backgroundActionContainer: { flexGrow: 1, flexShrink: 1 },
  backgroundAction: {
    backgroundColor: theme.desktop.raised,
    borderColor: theme.desktop.input,
    borderWidth: 1,
    minHeight: theme.touchTarget,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.space.sm,
  },
  backgroundLabel: { flexShrink: 1 },
  notices: {
    gap: theme.space.sm,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.md,
  },
  loading: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, minHeight: 36 },
  kickoff: { gap: theme.space.lg },
  switch: {
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    overflow: "hidden",
  },
  promptInput: { minHeight: 180, maxHeight: 360, textAlignVertical: "top" },
  goalInput: { minHeight: 88, maxHeight: 240, textAlignVertical: "top" },
  goalField: { gap: theme.space.sm, alignItems: "stretch" },
  generationNote: { fontSize: 13, lineHeight: 18, color: theme.desktop.mutedForeground },
}));

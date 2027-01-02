import {
  useTransferAction,
  transferLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import { RunnerPicker, RunnerStatus } from "@/components/features/runners/runner-picker";
import { WorktreeBranchDialog } from "./worktree-branch-dialog";
import { SessionStartGoalField } from "./session-start-goal-field";
import { SessionStartKickoffField } from "./session-start-kickoff-field";
import { type AgentSessionStartMode } from "@openducktor/core";
import { fixedRunner } from "@openducktor/frontend-core/queries/runners";
import { useSessionStartMcpState } from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import { type ModelPickerValue } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { ArrowRightLeft, Layers, Play, LoaderCircle, RefreshCw } from "lucide-react";
import { type FormEvent, memo, type ReactElement, type ReactNode } from "react";
import { ModelPicker } from "@/components/features/agents/model-picker";
import { SessionMcpAccordionField } from "@/components/features/agents/session-mcp/session-mcp-accordion-field";
import { BranchSelector } from "@/components/features/repository/branch-selector";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HeaderChip } from "@/components/ui/header-chip";
import { SegmentedControlItem, SegmentedControlRoot } from "@/components/ui/segmented-control";
import {
  isSessionStartModeUnavailable,
  sessionStartModeButtonLabel,
  sessionStartModelReadOnlyReason,
  sessionStartTargetBranchPlaceholder,
} from "@openducktor/frontend-core/sessions/start/session-start-display";
import {
  buildSessionStartConfirmDraft,
  resolveSessionStartAvailability,
  runnerRuntimeNotice,
  resolveSessionStartPickerPolicy,
  type SessionStartModalConfirmDraft,
  type SessionStartModalConfirmInput,
  type SessionStartModalModel,
  type SessionStartSourceOption,
} from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import type { SessionStartKickoffDraft } from "@openducktor/frontend-core/sessions/start/use-session-start-kickoff-draft";
import { useSessionStartSpeed } from "@openducktor/frontend-core/sessions/start/use-session-start-speed";
import {
  type SessionStartGoalDraft,
  useSessionStartInstructionDrafts,
} from "@openducktor/frontend-core/sessions/start/use-session-start-goal-draft";
import {
  useStartupDialogAttempt,
  useStartupDialogClose,
} from "@/features/session-startup/use-startup-dialog-attempt";
import {
  startupShowsProgress,
  startupTraceRows,
} from "@openducktor/frontend-core/sessions/startup/startup-trace";
import { StartupDialogProgress } from "@/features/session-startup/session-startup-dialog-progress";
import { cn } from "@/lib/utils";

export function SessionStartModal({ model }: { model: SessionStartModalModel }): ReactElement {
  const { open, title, onOpenChange } = model;
  const runner = fixedRunner(model.runnerChoice);
  const { goal: goalDraft, kickoff: kickoffDraft } = useSessionStartInstructionDrafts(model);
  const speed = useSessionStartSpeed(model);
  const startup = useStartupDialogAttempt(
    model.phase.kind === "progress" ? model.phase.startupAttemptId : null,
  );
  const { attempt, hasFailed } = startup;
  useStartupDialogClose(startup, open, () => onOpenChange(false));
  const showingProgress = hasFailed || startupShowsProgress(attempt);
  const isStarting = model.isStarting || (model.phase.kind === "progress" && !showingProgress);
  const hasTrace = attempt !== null && startupTraceRows(attempt).length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (isStarting) {
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        className={cn(
          "sm:max-w-2xl",
          showingProgress && "max-w-lg overflow-hidden p-0 sm:max-w-lg",
          hasTrace && "min-h-[min(18rem,calc(100dvh-2rem))] max-h-[min(30rem,calc(100dvh-2rem))]",
        )}
        aria-describedby={undefined}
        closeButton={isStarting ? null : undefined}
        onEscapeKeyDown={(event) => {
          const inMenu =
            event.target instanceof Element &&
            event.target.closest('[data-composer-editor][aria-expanded="true"]');
          if (isStarting || inMenu) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isStarting) event.preventDefault();
        }}
      >
        <DialogHeader className={cn(showingProgress && "border-b border-border px-4 py-3")}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <DialogTitle>{title}</DialogTitle>
            {runner ? (
              <HeaderChip>
                <RunnerStatus runner={runner} compact className="gap-1.5" />
              </HeaderChip>
            ) : null}
            {!isStarting && !showingProgress && <MoveStartTask model={model} />}
          </div>
        </DialogHeader>

        {model.phase.kind === "progress" && showingProgress ? (
          <StartupDialogProgress
            open={open}
            startupAttemptId={model.phase.startupAttemptId}
            onClose={() => onOpenChange(false)}
            onContinueInBackground={model.onContinueInBackground}
            onEditChoices={model.onEditChoices}
          />
        ) : (
          <SessionStartForm
            model={model}
            kickoffDraft={kickoffDraft}
            goalDraft={goalDraft}
            speed={speed}
          />
        )}
      </DialogContent>
      <WorktreeBranchDialog choice={model.worktreeChoice} />
    </Dialog>
  );
}

function SessionStartModelPickerField({
  model,
  speed,
  isReuseMode,
}: {
  model: SessionStartModalModel;
  speed: ReturnType<typeof useSessionStartSpeed>;
  isReuseMode: boolean;
}): ReactElement {
  const showNoProfilesNotice =
    model.supportsProfiles &&
    !isReuseMode &&
    !model.isSelectionCatalogLoading &&
    model.runtimeProfileOptions.length === 0;
  return (
    <div className="grid gap-1.5" data-testid="session-start-model-picker-field">
      <p className="text-sm font-medium text-foreground">Runtime and model</p>
      <SessionStartModelPicker model={model} speed={speed} />
      {model.modelUnavailableReason && !isReuseMode && (
        <p role="alert" className="wrap-anywhere text-sm text-destructive">
          {model.modelUnavailableReason}
        </p>
      )}
      {speed.blockedReason ? (
        <p role="alert" className="text-sm text-destructive">
          {speed.blockedReason}
        </p>
      ) : showNoProfilesNotice ? (
        <p className="text-xs text-muted-foreground">No agents are available for this runtime.</p>
      ) : null}
    </div>
  );
}

function MoveStartTask({ model }: { model: SessionStartModalModel }) {
  const move = useTransferAction();
  const workspaceId = model.workspace?.workspaceId;
  const taskId = model.taskId;
  if (!move || !taskId || !workspaceId || !model.runnerChoice?.locked) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => move({ kind: "task", workspaceId, taskId })}
    >
      <ArrowRightLeft aria-hidden="true" />
      {transferLabel}
    </Button>
  );
}

function SessionStartForm({
  model,
  kickoffDraft,
  goalDraft,
  speed,
}: {
  model: SessionStartModalModel;
  kickoffDraft: SessionStartKickoffDraft;
  goalDraft: SessionStartGoalDraft;
  speed: ReturnType<typeof useSessionStartSpeed>;
}): ReactElement {
  const { confirmLabel, onOpenChange, onConfirm } = model;
  const isStarting = model.isStarting || model.phase.kind === "progress";
  const runnerReason = model.runnerChoice?.reason;
  const { mcpServerOverrides, setMcpServerOverrides, mcpTarget } = useSessionStartMcpState(model);

  const availability = resolveSessionStartAvailability(model, {
    kickoffInvalid: kickoffDraft.invalid,
    goalError: goalDraft.blockedReason,
    speedBlockedReason: speed.blockedReason,
  });
  const { isReuseMode, requiresExistingSession, confirmDisabled } = availability;
  const confirmInput = buildSessionStartConfirmDraft({
    model,
    requiresExistingSession,
    effectiveSpeed: speed.effectiveSpeed,
    reuseSpeedChange: speed.reuseSpeedChange,
    kickoffPrompt: kickoffDraft.value,
    goalObjective: goalDraft.value,
    mcpServerOverrides: isReuseMode ? undefined : mcpServerOverrides,
  });
  const handleConfirm = (): void => {
    if (isStarting || confirmDisabled) {
      return;
    }
    onConfirm({ ...confirmInput, runInBackground: false });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    handleConfirm();
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit}>
      <DialogBody bleed className="pt-5 pb-4">
        <fieldset className="space-y-5" disabled={isStarting}>
          {model.runnerChoice && (runnerReason || !fixedRunner(model.runnerChoice)) ? (
            <RunnerPicker choice={model.runnerChoice} disabled={isStarting} />
          ) : null}
          <div
            className={cn("empty:hidden", runnerReason && "opacity-50")}
            inert={!!runnerReason || model.runnerChoice?.isPending}
          >
            <HeldFields held={!!runnerReason}>
              {runnerReason ? null : (
                <div className="space-y-5">
                  <StartSourceFields
                    model={model}
                    availability={availability}
                    isStarting={isStarting}
                  />
                  <SessionStartModelPickerField
                    model={model}
                    speed={speed}
                    isReuseMode={isReuseMode}
                  />

                  {!isReuseMode && model.workspace && model.selectedRuntimeKind && mcpTarget ? (
                    <SessionMcpAccordionField
                      workspace={model.workspace}
                      runtimeKind={model.selectedRuntimeKind}
                      runtimeProfileId={model.selectedModelSelection?.runtimeProfileId}
                      target={mcpTarget}
                      overrides={mcpServerOverrides}
                      onChangeOverrides={setMcpServerOverrides}
                      disabled={isStarting}
                      onNavigateAway={() => onOpenChange(false)}
                    />
                  ) : null}
                  {/* One block: each reveal owns the space above it, so a closing field ends flush. */}
                  <div className="flex flex-col">
                    <SessionStartGoalField draft={goalDraft} disabled={isStarting} />
                    <SessionStartKickoffField
                      draft={kickoffDraft}
                      disabled={isStarting}
                      loading={model.isKickoffPromptLoading}
                      error={model.kickoffPromptError}
                      onRetry={model.onRetryKickoffPrompt}
                      className={goalDraft.offered ? "pt-5" : undefined}
                    />
                  </div>
                </div>
              )}
            </HeldFields>
          </div>
        </fieldset>
      </DialogBody>

      <SessionStartModalFooter
        confirmDisabled={confirmDisabled}
        confirmLabel={confirmLabel}
        confirmInput={confirmInput}
        isStarting={isStarting}
        onContinueInBackground={
          model.phase.kind === "progress" ? model.onContinueInBackground : undefined
        }
        onConfirm={onConfirm}
        onOpenChange={onOpenChange}
      />
    </form>
  );
}

/** Keeps the last fields on screen while the runner cannot start work, so the dialog stays still. */
const HeldFields = memo(
  ({ children }: { held: boolean; children: ReactNode }) => children,
  (_, next) => next.held,
);

function StartSourceFields({
  model,
  availability,
  isStarting,
}: {
  model: SessionStartModalModel;
  availability: ReturnType<typeof resolveSessionStartAvailability>;
  isStarting: boolean;
}) {
  const { hasExistingSessionOptions, requiresExistingSession } = availability;
  const {
    availableStartModes,
    selectedStartMode,
    existingSessionOptions,
    selectedSourceSessionValue,
    showTargetBranchSelector = false,
    targetBranchOptions = [],
    selectedTargetBranch = "",
    onSelectStartMode,
    onSelectSourceSessionValue,
    onSelectTargetBranch,
  } = model;
  return (
    <>
      {model.checkoutError ? (
        <p role="alert" className="text-sm text-destructive">
          {model.checkoutError}
        </p>
      ) : null}
      <StartModeField
        availableStartModes={availableStartModes}
        hasExistingSessionOptions={hasExistingSessionOptions}
        selectedStartMode={selectedStartMode}
        onSelectStartMode={onSelectStartMode}
      />

      {requiresExistingSession ? (
        <ExistingSessionField
          disabled={isStarting || !hasExistingSessionOptions}
          existingSessionOptions={existingSessionOptions}
          selectedSourceSessionValue={selectedSourceSessionValue}
          onSelectSourceSessionValue={onSelectSourceSessionValue}
        />
      ) : null}

      {showTargetBranchSelector ? (
        <TargetBranchField
          disabled={isStarting || targetBranchOptions.length === 0}
          error={model.targetBranchError ?? null}
          selectedTargetBranch={selectedTargetBranch}
          targetBranchOptions={targetBranchOptions}
          onSelectTargetBranch={onSelectTargetBranch}
        />
      ) : null}
    </>
  );
}

type StartModeFieldProps = {
  availableStartModes: AgentSessionStartMode[];
  hasExistingSessionOptions: boolean;
  selectedStartMode: AgentSessionStartMode;
  onSelectStartMode: (startMode: AgentSessionStartMode) => void;
};

function StartModeField({
  availableStartModes,
  hasExistingSessionOptions,
  selectedStartMode,
  onSelectStartMode,
}: StartModeFieldProps): ReactElement | null {
  if (availableStartModes.length <= 1) {
    return null;
  }

  const isStartModeDisabled = (startMode: AgentSessionStartMode): boolean =>
    isSessionStartModeUnavailable(startMode, hasExistingSessionOptions);

  return (
    <div className="grid gap-1.5">
      <p className="text-sm font-medium text-foreground">Session mode</p>
      <SegmentedControlRoot size="lg" className="w-full" aria-label="Session mode">
        {availableStartModes.map((startMode) => {
          const isSelected = selectedStartMode === startMode;
          return (
            <SegmentedControlItem
              key={startMode}
              active={isSelected}
              size="lg"
              disabled={isStartModeDisabled(startMode)}
              onClick={() => onSelectStartMode(startMode)}
            >
              {sessionStartModeButtonLabel(startMode)}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControlRoot>
    </div>
  );
}

type ExistingSessionFieldProps = {
  disabled: boolean;
  existingSessionOptions: SessionStartSourceOption[];
  selectedSourceSessionValue: string;
  onSelectSourceSessionValue: (sourceSessionValue: string) => void;
};

function ExistingSessionField({
  disabled,
  existingSessionOptions,
  selectedSourceSessionValue,
  onSelectSourceSessionValue,
}: ExistingSessionFieldProps): ReactElement {
  return (
    <div className="grid gap-1.5" data-testid="session-start-source-field">
      <label className="text-sm font-medium text-foreground" htmlFor="session-start-source">
        Existing session
      </label>
      <Combobox
        value={selectedSourceSessionValue}
        options={existingSessionOptions}
        placeholder="Select session"
        searchPlaceholder="Search sessions…"
        disabled={disabled}
        className="sm:min-w-[28rem]"
        onValueChange={onSelectSourceSessionValue}
      />
    </div>
  );
}

type TargetBranchFieldProps = {
  disabled: boolean;
  /** Why the start cannot use the configured target branch, or null. */
  error: string | null;
  selectedTargetBranch: string;
  targetBranchOptions: ComboboxOption[];
  onSelectTargetBranch: (branch: string) => void;
};

function TargetBranchField({
  disabled,
  error,
  selectedTargetBranch,
  targetBranchOptions,
  onSelectTargetBranch,
}: TargetBranchFieldProps): ReactElement {
  return (
    <div className="grid gap-1.5" data-testid="session-start-target-branch-field">
      <label className="text-sm font-medium text-foreground" htmlFor="session-start-target-branch">
        Target branch
      </label>
      <BranchSelector
        value={selectedTargetBranch}
        options={targetBranchOptions}
        placeholder={sessionStartTargetBranchPlaceholder(targetBranchOptions.length)}
        disabled={disabled}
        className="sm:min-w-[28rem]"
        onValueChange={onSelectTargetBranch}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type SessionStartModalFooterProps = {
  confirmDisabled: boolean;
  confirmLabel: string;
  confirmInput: SessionStartModalConfirmDraft;
  isStarting: boolean;
  onContinueInBackground?: (() => void) | undefined;
  onConfirm: (input: SessionStartModalConfirmInput) => void;
  onOpenChange: (nextOpen: boolean) => void;
};

function SessionStartModalFooter({
  confirmDisabled,
  confirmLabel,
  confirmInput,
  isStarting,
  onContinueInBackground,
  onConfirm,
  onOpenChange,
}: SessionStartModalFooterProps): ReactElement {
  return (
    <DialogFooter className="mt-0 flex w-full items-stretch border-t border-border pt-5 sm:items-center">
      <Button
        type="button"
        variant="outline"
        onClick={() => onOpenChange(false)}
        disabled={isStarting}
      >
        Cancel
      </Button>

      <div className="flex w-full flex-col-reverse gap-2 [&>button]:w-full sm:w-auto sm:flex-row sm:items-center sm:[&>button]:w-auto">
        <Button
          type="button"
          variant="secondary"
          disabled={!onContinueInBackground && confirmDisabled}
          onClick={
            onContinueInBackground ?? (() => onConfirm({ ...confirmInput, runInBackground: true }))
          }
        >
          <Layers data-icon="inline-start" />
          {onContinueInBackground ? "Continue in background" : "Run in background"}
        </Button>
        <Button type="submit" disabled={confirmDisabled || isStarting} aria-busy={isStarting}>
          {isStarting ? (
            <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
          ) : (
            <Play data-icon="inline-start" />
          )}
          {isStarting ? "Starting…" : confirmLabel}
        </Button>
      </div>
    </DialogFooter>
  );
}

function SessionStartModelPicker({
  model,
  speed,
}: {
  model: SessionStartModalModel;
  speed: ReturnType<typeof useSessionStartSpeed>;
}): ReactElement {
  const {
    selectedModelSelection,
    selectedStartMode,
    isStarting,
    modelPickerRuntimes,
    favoriteState,
    runtimeDefinitionsError,
    onRetryRuntimeDefinitions,
    hasRuntimeSettingsSnapshot,
    runtimeSettingsError,
    onRetryRuntimeSettings,
    runtimeProfileOptions,
    variantOptions,
    onSelectModelPair,
    onSelectRuntimeProfile,
    onSelectVariant,
  } = model;
  const isReuseMode = selectedStartMode === "reuse";
  let selectedPickerValue: ModelPickerValue | null = null;
  if (selectedModelSelection?.runtimeKind && selectedModelSelection.providerId) {
    selectedPickerValue = {
      runtimeKind: selectedModelSelection.runtimeKind,
      providerId: selectedModelSelection.providerId,
      modelId: selectedModelSelection.modelId,
    };
    if (selectedModelSelection.runtimeProfileId) {
      selectedPickerValue.runtimeProfileId = selectedModelSelection.runtimeProfileId;
    }
  }
  const modelReadOnlyReason = sessionStartModelReadOnlyReason(isStarting);
  if (runtimeDefinitionsError) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm"
        role="alert"
      >
        <span className="min-w-0 text-destructive">
          Could not load runtimes: {runtimeDefinitionsError}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={onRetryRuntimeDefinitions}>
          <RefreshCw data-icon="inline-start" />
          Retry
        </Button>
      </div>
    );
  }

  if (!hasRuntimeSettingsSnapshot && runtimeSettingsError) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm"
        role="alert"
      >
        <span className="min-w-0 text-destructive">
          Runtime settings unavailable: {runtimeSettingsError}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={onRetryRuntimeSettings}>
          <RefreshCw data-icon="inline-start" />
          Retry
        </Button>
      </div>
    );
  }

  const notice = runnerRuntimeNotice(model);
  if (notice)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {notice}
      </p>
    );

  const selectionPolicy = resolveSessionStartPickerPolicy({
    isStarting,
    isReuseMode,
    readOnlyReason: modelReadOnlyReason,
    selectedModelSelection,
    modelPickerRuntimes,
    speedControl: speed.control,
    effectiveSpeed: speed.effectiveSpeed,
  });

  return (
    <ModelPicker
      runnerId={model.runnerChoice?.runnerId ?? null}
      triggerVariant="form"
      runtimes={modelPickerRuntimes}
      value={selectedPickerValue}
      favoriteState={favoriteState}
      selectionPolicy={selectionPolicy}
      options={{
        effort: {
          options: variantOptions,
          value: selectedModelSelection?.variant,
          onSelect: onSelectVariant,
        },
        profile: {
          options: runtimeProfileOptions,
          value: selectedModelSelection?.profileId,
          onSelect: onSelectRuntimeProfile,
        },
        speed: {
          control: speed.control,
        },
      }}
      placeholder="Select a model"
      triggerClassName="w-full justify-between"
      onValueChange={onSelectModelPair}
    />
  );
}

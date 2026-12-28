import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
  type SessionMcpServerOverrides,
} from "@openducktor/contracts";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import {
  type AgentModelSelection,
  type AgentSessionStartMode,
  STANDARD_SPEED,
} from "@openducktor/core";
import type { SelectOption } from "../../lib/select-option";
import {
  modelPickerRuntimeProfileId,
  selectableModelPickerCatalog,
} from "../model-selection/model-picker-model";
import type {
  ModelPickerFavoriteState,
  ModelPickerRuntime,
  ModelPickerSelectionPolicy,
  ModelPickerValue,
} from "../model-selection/model-picker-model";
import type { SpeedControlModel } from "../model-selection/use-speed-control";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";

/** A session that a reuse or fork can start from. */
export type SessionStartSourceOption = SelectOption & {
  sourceSession: AgentSessionIdentity;
  runtimeProfileId?: RuntimeProfileId | null;
  selectedModel?: AgentModelSelection | null;
  mcpServerOverrides?: SessionMcpServerOverrides | undefined;
};

/** The choices that confirm a start. `true` or no input confirms nothing. */
export type SessionStartModalConfirmInput =
  | boolean
  | {
      runInBackground: boolean;
      startMode: AgentSessionStartMode;
      sourceSessionOptionValue: string | null;
      targetBranch?: string;
      kickoffPrompt?: string | undefined;
      /** Goal mode: the goal that the start sets with its first message. */
      goalObjective?: string | undefined;
      speed?: string;
      mcpServerOverrides?: SessionMcpServerOverrides | undefined;
    };

export type SessionStartModalConfirmPayload = Exclude<SessionStartModalConfirmInput, boolean>;

export type SessionStartModalConfirmDraft = Omit<
  SessionStartModalConfirmPayload,
  "runInBackground"
>;

/** Goal mode of a launch that declares it. */
export type SessionStartGoalMode = {
  /** The default goal text, with the task and any human feedback filled in. */
  defaultObjective: string;
  /** Why the selected runtime cannot use Goal mode, or null. */
  unavailableReason: string | null;
  /** An agent writes the goal from the task with the repository default model. */
  generation:
    | { kind: "available"; run: () => Promise<string> }
    | { kind: "unavailable"; reason: string };
};

/** The state and handlers that a session start view shows. */
export type SessionStartModalModel = {
  phase: { kind: "choices" } | { kind: "progress"; startupAttemptId: string };
  onContinueInBackground: () => void;
  onEditChoices: () => void;
  open: boolean;
  runnerChoice?: import("../../queries/runners").RunnerChoice;
  checkoutError?: string | null;
  /** True during the first read of the checkout settings and branches. */
  checkoutPending?: boolean;
  /** The checkout of the workspace on the runner that runs the session. */
  workspace?: WorkspaceCheckoutRef | null | undefined;
  requestId?: string | undefined;
  taskId?: string | undefined;
  role?: AgentRole | undefined;
  targetWorkingDirectory?: string | null | undefined;
  kickoffPrompt?: string | undefined;
  isKickoffPromptLoading?: boolean;
  kickoffPromptError?: string | null;
  onRetryKickoffPrompt?: () => void;
  /** Present only when the launch offers Goal mode. */
  goalMode?: SessionStartGoalMode | undefined;
  title: string;
  description: string;
  confirmLabel: string;
  backgroundConfirmLabel?: string;
  cancelLabel?: string;
  selectedModelSelection: AgentModelSelection | null;
  /** Uncoerced initial fresh-session speed from explicit launch intent or saved repo/role defaults. */
  initialFreshSpeed?: string | undefined;
  selectedRuntimeKind: RuntimeKind | null;
  selectedRuntimeProfileId?: RuntimeProfileId | null;
  modelPickerRuntimes: ModelPickerRuntime[];
  favoriteState: ModelPickerFavoriteState;
  supportsProfiles: boolean;
  supportsVariants: boolean;
  selectionCatalogError: string | null;
  disabledModelReason?: string | null;
  /** Why the runtime of the start is not ready, or null. */
  runtimeBlockedReason?: string | null;
  isSelectionCatalogLoading: boolean;
  runtimeDefinitionsError: string | null;
  isRuntimeDefinitionsLoading: boolean;
  onRetryRuntimeDefinitions: () => void;
  runtimeSettingsError: string | null;
  isRuntimeSettingsLoading: boolean;
  hasRuntimeSettingsSnapshot: boolean;
  onRetryRuntimeSettings: () => void;
  runtimeProfileOptions: SelectOption[];
  variantOptions: SelectOption[];
  availableStartModes: AgentSessionStartMode[];
  selectedStartMode: AgentSessionStartMode;
  existingSessionOptions: SessionStartSourceOption[];
  selectedSourceSessionValue: string;
  showTargetBranchSelector?: boolean;
  targetBranchOptions?: SelectOption[];
  /** Empty when the start has no target branch yet, such as when the configured one is missing. */
  selectedTargetBranch?: string;
  /** Why the start cannot use the configured target branch, or null. */
  targetBranchError?: string | null;
  onSelectStartMode: (startMode: AgentSessionStartMode) => void;
  onSelectSourceSessionValue: (sourceSessionValue: string) => void;
  onSelectTargetBranch?: (branch: string) => void;
  onSelectRuntimeProfile: (profileId: string) => void;
  onSelectModelPair: (value: ModelPickerValue) => void;
  onSelectVariant: (variant: string) => void;
  allowRunInBackground?: boolean;
  isStarting: boolean;
  onOpenChange: (nextOpen: boolean) => void;
  onConfirm: (input?: SessionStartModalConfirmInput) => void;
};

export type SessionStartAvailability = {
  hasExistingSessionOptions: boolean;
  isReuseMode: boolean;
  requiresExistingSession: boolean;
  /** True while a start runs or while `blockedReason` is set. */
  confirmDisabled: boolean;
  /** Why Start is disabled, or null. A running start has no reason, as its progress shows. */
  blockedReason: string | null;
  runtimeProfileDisabled: boolean;
  variantDisabled: boolean;
};

/** The selectable catalog of the selected runtime profile. */
const selectedRuntimeCatalog = (model: SessionStartModalModel) => {
  const targetProfileId = model.selectedRuntimeKind
    ? resolveRuntimeProfileId(
        model.selectedRuntimeKind,
        model.selectedRuntimeProfileId ?? model.selectedModelSelection?.runtimeProfileId,
      )
    : null;
  return selectableModelPickerCatalog(
    model.modelPickerRuntimes.find((runtime) =>
      targetProfileId
        ? modelPickerRuntimeProfileId(runtime) === targetProfileId
        : runtime.descriptor.kind === model.selectedRuntimeKind,
    )?.resource,
  );
};

export function runnerRuntimeNotice(model: SessionStartModalModel): string | null {
  const runner = model.runnerChoice?.runner;
  if (
    !runner ||
    !model.runnerChoice?.ready ||
    model.selectedStartMode === "reuse" ||
    model.modelPickerRuntimes.length ||
    model.isSelectionCatalogLoading ||
    model.selectionCatalogError ||
    !model.hasRuntimeSettingsSnapshot ||
    model.isRuntimeDefinitionsLoading ||
    model.runtimeDefinitionsError
  )
    return null;
  return model.runnerChoice.showRunner
    ? `No runtime is available on ${runner.displayName}. Enable a runtime profile on this runner in Settings.`
    : "No runtime is available. Enable a runtime profile in Settings.";
}

/** The first cause that blocks Start, in the order that the user can fix the causes. */
const sessionStartBlockedReason = (
  model: SessionStartModalModel,
  kickoffInvalid: boolean,
  goalError: string | null,
  speedBlockedReason: string | null,
): string | null => {
  if (model.isStarting) return null;
  if (model.runnerChoice?.reason) return model.runnerChoice.reason;
  if (model.checkoutError) return model.checkoutError;
  if (model.runnerChoice?.isPending || model.checkoutPending) return "Loading checkout settings…";
  const reuse = model.selectedStartMode === "reuse";
  const needsSource = reuse || model.selectedStartMode === "fork";
  if (model.isRuntimeDefinitionsLoading) return "Loading the runtimes…";
  if (model.runtimeDefinitionsError !== null) return "The runtimes did not load.";
  if (!model.hasRuntimeSettingsSnapshot && model.isRuntimeSettingsLoading) {
    return "Loading the runtime settings…";
  }
  if (!model.hasRuntimeSettingsSnapshot && model.runtimeSettingsError !== null) {
    return "The runtime settings did not load.";
  }
  if (model.runtimeBlockedReason) return model.runtimeBlockedReason;
  if (model.isKickoffPromptLoading === true) return "Loading the first message…";
  if (model.kickoffPromptError) return "Could not load the first message.";
  if (!reuse && model.selectionCatalogError !== null) return "The models did not load.";
  if (!reuse && model.isSelectionCatalogLoading) return "Loading the models…";
  if (!reuse && model.disabledModelReason) return model.disabledModelReason;
  if (model.showTargetBranchSelector && !model.selectedTargetBranch) {
    return "Choose a target branch to start.";
  }
  const notice = runnerRuntimeNotice(model);
  if (notice) return notice;
  if (!reuse && (!model.selectedRuntimeKind || !model.selectedModelSelection)) {
    return "Choose a model to start.";
  }
  if (!reuse && model.supportsProfiles && selectedRuntimeCatalog(model)?.profiles?.length === 0) {
    return "The runtime has no agents to start a session.";
  }
  if (
    needsSource &&
    !model.existingSessionOptions.some(
      (option) => option.value === model.selectedSourceSessionValue,
    )
  ) {
    return "Choose a source session to start.";
  }
  if (speedBlockedReason) return speedBlockedReason;
  if (kickoffInvalid) return "Write the custom instructions, or turn them off.";
  return goalError;
};

/**
 * Which fields of a start are usable, and whether the start can be confirmed. `kickoffInvalid` is
 * true when the custom instructions are on and blank. `goalError` is why the goal text of Goal
 * mode cannot start.
 */
export const resolveSessionStartAvailability = (
  model: SessionStartModalModel,
  {
    kickoffInvalid,
    goalError = null,
    speedBlockedReason = null,
  }: {
    kickoffInvalid: boolean;
    goalError?: string | null;
    speedBlockedReason?: string | null;
  },
): SessionStartAvailability => {
  const {
    existingSessionOptions,
    selectedStartMode,
    isStarting,
    isSelectionCatalogLoading,
    selectedModelSelection,
    runtimeProfileOptions,
    supportsVariants,
    variantOptions,
  } = model;
  const hasExistingSessionOptions = existingSessionOptions.length > 0;
  const isReuseMode = selectedStartMode === "reuse";
  const requiresExistingSession = selectedStartMode === "reuse" || selectedStartMode === "fork";
  const blockedReason = sessionStartBlockedReason(
    model,
    kickoffInvalid,
    goalError,
    speedBlockedReason,
  );
  const confirmDisabled = isStarting || blockedReason !== null;
  const runtimeProfileDisabled =
    isStarting ||
    isReuseMode ||
    isSelectionCatalogLoading ||
    !selectedModelSelection ||
    runtimeProfileOptions.length === 0;
  const variantDisabled =
    isStarting ||
    isReuseMode ||
    isSelectionCatalogLoading ||
    !selectedModelSelection ||
    !supportsVariants ||
    variantOptions.length === 0;

  return {
    hasExistingSessionOptions,
    isReuseMode,
    requiresExistingSession,
    confirmDisabled,
    blockedReason,
    runtimeProfileDisabled,
    variantDisabled,
  };
};

/** The confirm input of the current choices. Fresh/fork sends non-standard effective speed; reuse sends only explicit changes. */
export const buildSessionStartConfirmDraft = ({
  model,
  requiresExistingSession,
  effectiveSpeed,
  reuseSpeedChange,
  kickoffPrompt,
  goalObjective,
  mcpServerOverrides,
}: {
  model: Pick<
    SessionStartModalModel,
    | "selectedStartMode"
    | "selectedSourceSessionValue"
    | "showTargetBranchSelector"
    | "selectedTargetBranch"
  >;
  requiresExistingSession: boolean;
  effectiveSpeed: string;
  reuseSpeedChange: string | undefined;
  kickoffPrompt: string | undefined;
  goalObjective?: string | undefined;
  mcpServerOverrides?: SessionMcpServerOverrides | undefined;
}): SessionStartModalConfirmDraft => {
  const confirmInput: SessionStartModalConfirmDraft = {
    startMode: model.selectedStartMode,
    sourceSessionOptionValue: requiresExistingSession ? model.selectedSourceSessionValue : null,
  };
  const speed =
    model.selectedStartMode === "reuse"
      ? reuseSpeedChange
      : effectiveSpeed !== STANDARD_SPEED
        ? effectiveSpeed
        : undefined;
  if (speed !== undefined) confirmInput.speed = speed;
  if (kickoffPrompt !== undefined) confirmInput.kickoffPrompt = kickoffPrompt;
  if (goalObjective !== undefined) confirmInput.goalObjective = goalObjective;
  if (model.selectedStartMode !== "reuse" && mcpServerOverrides !== undefined) {
    confirmInput.mcpServerOverrides = mcpServerOverrides;
  }
  if (model.showTargetBranchSelector) {
    confirmInput.targetBranch = model.selectedTargetBranch ?? "";
  }
  return confirmInput;
};

/** Resolves whether the session start model picker is editable, speed-only (reuse), or read-only. */
export const resolveSessionStartPickerPolicy = ({
  isStarting,
  isReuseMode,
  readOnlyReason,
  selectedModelSelection,
  modelPickerRuntimes,
  speedControl,
  effectiveSpeed,
}: {
  isStarting: boolean;
  isReuseMode: boolean;
  readOnlyReason: string;
  selectedModelSelection: Pick<AgentModelSelection, "runtimeKind" | "runtimeProfileId"> | null;
  modelPickerRuntimes: readonly ModelPickerRuntime[];
  speedControl: Pick<SpeedControlModel, "levels"> | null;
  effectiveSpeed: string;
}): ModelPickerSelectionPolicy => {
  if (isStarting) {
    return { kind: "read_only", reason: readOnlyReason };
  }
  if (!isReuseMode) {
    return { kind: "editable" };
  }
  const reusedProfileId = selectedModelSelection?.runtimeKind
    ? resolveRuntimeProfileId(
        selectedModelSelection.runtimeKind,
        selectedModelSelection.runtimeProfileId,
      )
    : null;
  const reusedRuntime = reusedProfileId
    ? modelPickerRuntimes.find(
        (runtime) => modelPickerRuntimeProfileId(runtime) === reusedProfileId,
      )
    : undefined;
  const runtimeSupportsSpeed =
    reusedRuntime !== undefined && reusedRuntime.descriptor.capabilities.speed.support !== "none";
  if (!runtimeSupportsSpeed) {
    return { kind: "read_only", reason: readOnlyReason };
  }
  const catalogLoadingOrFailed =
    reusedRuntime.resource.status === "loading" || reusedRuntime.resource.status === "failed";
  const hasEditableSpeed =
    (speedControl !== null && speedControl.levels.length > 0) || effectiveSpeed !== STANDARD_SPEED;
  if (!catalogLoadingOrFailed && !hasEditableSpeed) {
    return { kind: "read_only", reason: readOnlyReason };
  }
  const policy: ModelPickerSelectionPolicy = {
    kind: "speed_only",
    runtimeKind: reusedRuntime.descriptor.kind,
    reason: readOnlyReason,
  };
  if (reusedRuntime.runtimeProfileId) {
    policy.runtimeProfileId = reusedRuntime.runtimeProfileId;
  }
  return policy;
};

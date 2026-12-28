import {
  type AgentRuntimes,
  defaultRuntimeProfileFromSetting,
  isDefaultRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import type { ReactElement } from "react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogLoadingContent } from "@/components/ui/dialog-loading";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { sortRuntimeProfiles } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { RuntimeExecutableValidationState } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { RuntimeKindSidebar, RuntimePolicyPanel } from "./settings-agent-runtimes-panel";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { SETTINGS_SPLIT_CLASS_NAME } from "./settings-modal-constants";
import { RuntimeProfileEditor } from "./settings-runtime-profile-editor";
import type { ProfileModelSelection } from "./settings-runtime-models";
import {
  EMPTY_RUNTIME_PROFILE_VALIDATION,
  type PendingRuntimeProfileSecrets,
  syncAgentRuntimesWithProfiles,
  validateRuntimeProfilesDraft,
} from "./settings-runtime-profiles-model";
import type { RuntimeProfilesControllerSlice } from "./use-settings-modal-controller-helpers";

type RuntimeExecutableFocusRequest = Extract<
  SettingsContentFocusRequest,
  { kind: "runtime-executable" }
>;

type AgentRuntimesSectionProps = {
  modelSelection?: ProfileModelSelection | undefined;
  agentRuntimes: AgentRuntimes | null;
  runtimeProfiles?: RuntimeProfilesControllerSlice;
  runtimeDefinitions: RuntimeDescriptor[];
  isLoadingRuntimeDefinitions: boolean;
  runtimeDefinitionsError: string | null;
  runtimeDiscoveryError: string | null;
  executableValidation: RuntimeExecutableValidationState;
  onRetryRuntimeDefinitions: () => Promise<RuntimeDescriptor[]>;
  onCheckAgain: () => Promise<void>;
  isCheckingExecutables: boolean;
  disabled: boolean;
  requiresClaudeDangerAcknowledgement: boolean;
  isClaudeDangerAcknowledged: boolean;
  onClaudeDangerAcknowledgedChange: (value: boolean) => void;
  requiresCodexDangerAcknowledgement: boolean;
  isCodexDangerAcknowledged: boolean;
  onCodexDangerAcknowledgedChange: (acknowledged: boolean) => void;
  onUpdateAgentRuntimes: (updater: (current: AgentRuntimes) => AgentRuntimes) => void;
  focusRequest?: RuntimeExecutableFocusRequest | null;
  onFocusRequestHandled?: ((request: SettingsContentFocusRequest) => void) | undefined;
};

const EMPTY_SECRETS: PendingRuntimeProfileSecrets = {};
const NOOP = (): void => {};
const DEFAULT_EDITOR = {
  baseline: undefined,
  supportsRuntimeProfiles: true,
  pendingSecrets: EMPTY_SECRETS,
  setSecretValue: NOOP,
  clearSecretDraft: NOOP,
  setActiveIncompleteEnvironmentRow: NOOP,
};

const sortRuntimeDefinitionsForSettings = (
  runtimeDefinitions: RuntimeDescriptor[],
): RuntimeDescriptor[] =>
  runtimeDefinitions.toSorted((left, right) => {
    if (left.kind === "opencode") return -1;
    if (right.kind === "opencode") return 1;
    return left.label.localeCompare(right.label);
  });

const resolveEffectiveProfiles = (
  runtimeProfiles: RuntimeProfileSettings[] | undefined,
  sortedRuntimeDefinitions: RuntimeDescriptor[],
  agentRuntimes: AgentRuntimes,
): RuntimeProfileSettings[] => {
  if (runtimeProfiles && runtimeProfiles.length > 0) return runtimeProfiles;
  return sortedRuntimeDefinitions.map((definition) =>
    defaultRuntimeProfileFromSetting(
      definition.kind,
      agentRuntimes[definition.kind],
      definition.label,
    ),
  );
};

type RuntimeErrorsBannerProps = {
  runtimeDiscoveryError: string | null;
  runtimeDefinitionsError: string | null;
  executableValidation: RuntimeExecutableValidationState;
  disabled: boolean;
  isCheckingExecutables: boolean;
  isLoadingRuntimeDefinitions: boolean;
  onCheckAgain: () => Promise<void>;
  onRetryRuntimeDefinitions: () => Promise<RuntimeDescriptor[]>;
};

function RuntimeErrorsBanner({
  runtimeDiscoveryError,
  runtimeDefinitionsError,
  executableValidation,
  disabled,
  isCheckingExecutables,
  isLoadingRuntimeDefinitions,
  onCheckAgain,
  onRetryRuntimeDefinitions,
}: RuntimeErrorsBannerProps): ReactElement | null {
  const { error, checkingRuntimeKinds } = executableValidation;
  if (!runtimeDiscoveryError && !runtimeDefinitionsError && !error) return null;
  return (
    <div className="max-h-36 overflow-auto px-6 pt-3">
      {runtimeDiscoveryError ? (
        <div className="flex items-center justify-between gap-3 text-sm" role="alert">
          <span className="text-destructive">
            Failed to check runtime executables: {runtimeDiscoveryError}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || isCheckingExecutables}
            onClick={() => void onCheckAgain()}
          >
            Retry runtime detection
          </Button>
        </div>
      ) : null}

      {runtimeDefinitionsError ? (
        <div className="flex items-center justify-between gap-3 text-sm" role="alert">
          <span className="text-destructive">
            Could not load runtimes: {runtimeDefinitionsError}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || isLoadingRuntimeDefinitions}
            onClick={() => {
              void onRetryRuntimeDefinitions().catch((error) => {
                toast.error("Could not load runtimes", {
                  description: errorMessage(error),
                });
              });
            }}
          >
            Reload runtimes
          </Button>
        </div>
      ) : null}

      {error ? (
        <div className="flex items-center justify-between gap-3 text-sm" role="alert">
          <span className="text-destructive">
            Failed to check runtime executables: {errorMessage(error)}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || checkingRuntimeKinds.length > 0}
            onClick={() => void executableValidation.refetch()}
          >
            Retry executable check
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const resolveRuntimeSectionSelection = ({
  sortedRuntimeDefinitions,
  runtimeProfiles,
  agentRuntimes,
  selectedRuntimeKind,
  requestedRuntimeKind,
  selectedProfileIdByKind,
}: {
  sortedRuntimeDefinitions: RuntimeDescriptor[];
  runtimeProfiles: RuntimeProfileSettings[] | undefined;
  agentRuntimes: AgentRuntimes;
  selectedRuntimeKind: RuntimeKind | null;
  requestedRuntimeKind: RuntimeKind | null;
  selectedProfileIdByKind: Partial<Record<RuntimeKind, RuntimeProfileId>>;
}) => {
  const effectiveSelectedRuntimeKind = requestedRuntimeKind ?? selectedRuntimeKind;
  const selectedDefinition =
    sortedRuntimeDefinitions.find(
      (definition) => definition.kind === effectiveSelectedRuntimeKind,
    ) ?? sortedRuntimeDefinitions[0];
  const effectiveProfiles = resolveEffectiveProfiles(
    runtimeProfiles,
    sortedRuntimeDefinitions,
    agentRuntimes,
  );
  if (!selectedDefinition) {
    return {
      selectedDefinition: undefined,
      effectiveProfiles,
      selectedProfileId: undefined,
      selectedProfile: undefined,
    };
  }
  const kind = selectedDefinition.kind;
  const selectedProfileId =
    requestedRuntimeKind === kind ? kind : (selectedProfileIdByKind[kind] ?? kind);
  const kindProfiles = sortRuntimeProfiles(
    effectiveProfiles.filter((profile) => profile.runtimeKind === kind),
    undefined,
    { preserveOrder: true },
  );
  const selectedProfile =
    kindProfiles.find((profile) => profile.id === selectedProfileId) ?? kindProfiles[0];
  return { selectedDefinition, effectiveProfiles, selectedProfileId, selectedProfile };
};

export function AgentRuntimesSection({ agentRuntimes, ...props }: AgentRuntimesSectionProps) {
  const [kind, selectKind] = useState<RuntimeKind | null>(null);
  if (!agentRuntimes) {
    return <DialogLoadingContent loading label="Loading profiles…" />;
  }
  return (
    <RuntimeProfiles
      key={props.runtimeProfiles?.runnerId}
      {...props}
      agentRuntimes={agentRuntimes}
      selectedRuntimeKind={kind}
      onSelectKind={selectKind}
    />
  );
}

function RuntimeProfiles({
  selectedRuntimeKind,
  onSelectKind,
  modelSelection,
  agentRuntimes,
  runtimeProfiles,
  runtimeDefinitions,
  isLoadingRuntimeDefinitions,
  runtimeDefinitionsError,
  runtimeDiscoveryError,
  executableValidation,
  onRetryRuntimeDefinitions,
  onCheckAgain,
  isCheckingExecutables,
  disabled,
  requiresClaudeDangerAcknowledgement,
  isClaudeDangerAcknowledged,
  onClaudeDangerAcknowledgedChange,
  requiresCodexDangerAcknowledgement,
  isCodexDangerAcknowledged,
  onCodexDangerAcknowledgedChange,
  onUpdateAgentRuntimes,
  focusRequest = null,
  onFocusRequestHandled,
}: AgentRuntimesSectionProps & {
  agentRuntimes: AgentRuntimes;
  selectedRuntimeKind: RuntimeKind | null;
  onSelectKind: (kind: RuntimeKind) => void;
}): ReactElement {
  const sortedRuntimeDefinitions = sortRuntimeDefinitionsForSettings(runtimeDefinitions);
  const [selectedProfileIdByKind, setSelectedProfileIdByKind] = useState<
    Partial<Record<RuntimeKind, RuntimeProfileId>>
  >({});
  const [autofocusNameProfileId, setAutofocusNameProfileId] = useState<RuntimeProfileId | null>(
    null,
  );
  const requestedRuntimeKind = focusRequest?.runtimeKind ?? null;
  const editorSlice = runtimeProfiles ?? DEFAULT_EDITOR;
  const { supportsRuntimeProfiles } = editorSlice;
  const { selectedDefinition, effectiveProfiles, selectedProfileId, selectedProfile } =
    resolveRuntimeSectionSelection({
      sortedRuntimeDefinitions,
      runtimeProfiles: runtimeProfiles?.draft,
      agentRuntimes,
      selectedRuntimeKind,
      requestedRuntimeKind,
      selectedProfileIdByKind,
    });
  const validation = useMemo(
    () =>
      runtimeProfiles?.validation ??
      validateRuntimeProfilesDraft(effectiveProfiles, undefined, EMPTY_SECRETS),
    [effectiveProfiles, runtimeProfiles?.validation],
  );

  const selectProfile = (kind: RuntimeKind, id: RuntimeProfileId) => {
    onSelectKind(kind);
    setSelectedProfileIdByKind((current) =>
      current[kind] === id ? current : { ...current, [kind]: id },
    );
  };

  const updateProfiles = (
    updater: (current: RuntimeProfileSettings[]) => RuntimeProfileSettings[],
  ): void => {
    if (runtimeProfiles) {
      runtimeProfiles.updateProfiles(updater);
      return;
    }
    const nextProfiles = updater(effectiveProfiles);
    onUpdateAgentRuntimes((current) => syncAgentRuntimesWithProfiles(current, nextProfiles));
  };

  const updateSelectedProfile = (
    updater: (current: RuntimeProfileSettings) => RuntimeProfileSettings,
  ) => {
    updateProfiles((current) =>
      current.map((entry) => (entry.id === selectedProfile?.id ? updater(entry) : entry)),
    );
  };

  const errorBanner = (
    <RuntimeErrorsBanner
      runtimeDiscoveryError={runtimeDiscoveryError}
      runtimeDefinitionsError={runtimeDefinitionsError}
      executableValidation={executableValidation}
      disabled={disabled}
      isCheckingExecutables={isCheckingExecutables}
      isLoadingRuntimeDefinitions={isLoadingRuntimeDefinitions}
      onCheckAgain={onCheckAgain}
      onRetryRuntimeDefinitions={onRetryRuntimeDefinitions}
    />
  );

  if (!selectedDefinition) {
    return (
      <div className="grid gap-4 p-5">
        {errorBanner}
        <div className="rounded-md border border-border bg-card p-4 text-sm text-muted-foreground">
          No runtimes are available.
        </div>
      </div>
    );
  }

  const kind = selectedDefinition.kind;
  const removeSelectedProfile = () => {
    updateProfiles((current) => current.filter((entry) => entry.id !== selectedProfile?.id));
    selectProfile(kind, kind);
  };
  const focusHandled = () => {
    selectProfile(kind, kind);
    if (focusRequest?.runtimeKind === kind) onFocusRequestHandled?.(focusRequest);
  };
  const isCheckingKind =
    isCheckingExecutables || executableValidation.checkingRuntimeKinds.includes(kind);

  return (
    <div className={`settings-runtimes ${SETTINGS_SPLIT_CLASS_NAME}`}>
      <RuntimeKindSidebar
        sortedRuntimeDefinitions={sortedRuntimeDefinitions}
        selectedKind={kind}
        selectedProfileId={selectedProfileId}
        selectedKindLabel={selectedDefinition.label}
        effectiveProfiles={effectiveProfiles}
        validationByProfileId={validation.byProfileId}
        supportsRuntimeProfiles={supportsRuntimeProfiles}
        disabled={disabled}
        onSelectKind={onSelectKind}
        onSelectProfile={selectProfile}
        onAddProfile={(nextProfile) => {
          setAutofocusNameProfileId(nextProfile.id);
          updateProfiles((current) => [...current, nextProfile]);
          selectProfile(kind, nextProfile.id);
        }}
        agentRuntimes={agentRuntimes}
      />
      <div
        id={`agent-runtime-panel-${kind}`}
        role="tabpanel"
        aria-labelledby={`agent-runtime-tab-${kind}`}
        className="settings-pane flex min-h-0 min-w-0 flex-col overflow-clip"
      >
        {selectedProfile ? (
          <RuntimeProfileEditor
            key={selectedProfile.id}
            profile={selectedProfile}
            modelSelection={modelSelection}
            profileValidation={
              validation.byProfileId[selectedProfile.id] ?? EMPTY_RUNTIME_PROFILE_VALIDATION
            }
            definition={selectedDefinition}
            runtimeProfiles={editorSlice}
            executableResults={executableValidation.results}
            isCheckingExecutable={isCheckingKind}
            disabled={disabled}
            focusExecutable={
              requestedRuntimeKind === kind && isDefaultRuntimeProfileId(kind, selectedProfile.id)
            }
            shouldAutofocusName={autofocusNameProfileId === selectedProfile.id}
            onNameAutofocused={() => setAutofocusNameProfileId(null)}
            onFocusExecutableHandled={focusHandled}
            onUpdateProfile={updateSelectedProfile}
            onRemoveProfile={
              isDefaultRuntimeProfileId(kind, selectedProfile.id)
                ? undefined
                : removeSelectedProfile
            }
            onCheckAgain={() => void onCheckAgain()}
            errorBanner={errorBanner}
            policySection={
              <RuntimePolicyPanel
                kind={kind}
                agentRuntimes={agentRuntimes}
                disabled={disabled}
                requiresClaudeDangerAcknowledgement={requiresClaudeDangerAcknowledgement}
                isClaudeDangerAcknowledged={isClaudeDangerAcknowledged}
                onClaudeDangerAcknowledgedChange={onClaudeDangerAcknowledgedChange}
                requiresCodexDangerAcknowledgement={requiresCodexDangerAcknowledgement}
                isCodexDangerAcknowledged={isCodexDangerAcknowledged}
                onCodexDangerAcknowledgedChange={onCodexDangerAcknowledgedChange}
                onUpdateAgentRuntimes={onUpdateAgentRuntimes}
              />
            }
          />
        ) : null}
      </div>
    </div>
  );
}

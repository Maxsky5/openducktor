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
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { sortRuntimeProfiles } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import type { RuntimeExecutableValidationState } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { RuntimeKindSidebar, RuntimePolicyPanel } from "./settings-agent-runtimes-panel";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { RuntimeProfileEditor } from "./settings-runtime-profile-editor";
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
  agentRuntimes: AgentRuntimes;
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
  executableQueryError: string | null;
  disabled: boolean;
  isCheckingExecutables: boolean;
  isLoadingRuntimeDefinitions: boolean;
  isCheckingValidation: boolean;
  onCheckAgain: () => Promise<void>;
  onRetryRuntimeDefinitions: () => Promise<RuntimeDescriptor[]>;
  onRetryExecutableValidation: () => void;
};

function RuntimeErrorsBanner({
  runtimeDiscoveryError,
  runtimeDefinitionsError,
  executableQueryError,
  disabled,
  isCheckingExecutables,
  isLoadingRuntimeDefinitions,
  isCheckingValidation,
  onCheckAgain,
  onRetryRuntimeDefinitions,
  onRetryExecutableValidation,
}: RuntimeErrorsBannerProps): ReactElement {
  return (
    <>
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

      {executableQueryError ? (
        <div className="flex items-center justify-between gap-3 text-sm" role="alert">
          <span className="text-destructive">
            Failed to check runtime executables: {executableQueryError}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || isCheckingValidation}
            onClick={onRetryExecutableValidation}
          >
            Retry executable check
          </Button>
        </div>
      ) : null}
    </>
  );
}

const resolveRuntimeSectionSelection = ({
  sortedRuntimeDefinitions,
  runtimeProfiles,
  agentRuntimes,
  selectedRuntimeKind,
  lastFocusedRuntimeKind,
  requestedRuntimeKind,
  selectedProfileIdByKind,
}: {
  sortedRuntimeDefinitions: RuntimeDescriptor[];
  runtimeProfiles: RuntimeProfileSettings[] | undefined;
  agentRuntimes: AgentRuntimes;
  selectedRuntimeKind: string;
  lastFocusedRuntimeKind: RuntimeKind | null;
  requestedRuntimeKind: RuntimeKind | null;
  selectedProfileIdByKind: Partial<Record<RuntimeKind, RuntimeProfileId>>;
}) => {
  const effectiveSelectedRuntimeKind =
    requestedRuntimeKind ?? (selectedRuntimeKind || lastFocusedRuntimeKind);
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
  const selectedProfileId = selectedProfileIdByKind[kind] ?? kind;
  const kindProfiles = sortRuntimeProfiles(
    effectiveProfiles.filter((profile) => profile.runtimeKind === kind),
    undefined,
    { preserveOrder: true },
  );
  const selectedProfile =
    kindProfiles.find((profile) => profile.id === selectedProfileId) ?? kindProfiles[0];
  return { selectedDefinition, effectiveProfiles, selectedProfileId, selectedProfile };
};

export function AgentRuntimesSection({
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
}: AgentRuntimesSectionProps): ReactElement {
  const sortedRuntimeDefinitions = sortRuntimeDefinitionsForSettings(runtimeDefinitions);
  const [selectedRuntimeKind, setSelectedRuntimeKind] = useState("");
  const [selectedProfileIdByKind, setSelectedProfileIdByKind] = useState<
    Partial<Record<RuntimeKind, RuntimeProfileId>>
  >({});
  const [autofocusNameProfileId, setAutofocusNameProfileId] = useState<RuntimeProfileId | null>(
    null,
  );
  const lastFocusedRuntimeKind = useRef<RuntimeKind | null>(null);
  const requestedRuntimeKind = focusRequest?.runtimeKind ?? null;
  const executableQueryError = executableValidation.error
    ? errorMessage(executableValidation.error)
    : null;
  const supportsRuntimeProfiles = runtimeProfiles?.supportsRuntimeProfiles ?? true;
  const { selectedDefinition, effectiveProfiles, selectedProfileId, selectedProfile } =
    resolveRuntimeSectionSelection({
      sortedRuntimeDefinitions,
      runtimeProfiles: runtimeProfiles?.draft,
      agentRuntimes,
      selectedRuntimeKind,
      lastFocusedRuntimeKind: lastFocusedRuntimeKind.current,
      requestedRuntimeKind,
      selectedProfileIdByKind,
    });
  const fallbackValidation = useMemo(
    () =>
      runtimeProfiles
        ? null
        : validateRuntimeProfilesDraft(effectiveProfiles, undefined, EMPTY_SECRETS),
    [effectiveProfiles, runtimeProfiles],
  );
  const validation = runtimeProfiles?.validation ?? fallbackValidation!;
  const editorSlice = useMemo(
    () =>
      runtimeProfiles ?? {
        baseline: undefined,
        supportsRuntimeProfiles: true,
        pendingSecrets: EMPTY_SECRETS,
        setSecretValue: NOOP,
        clearSecretDraft: NOOP,
        setActiveIncompleteEnvironmentRow: NOOP,
      },
    [runtimeProfiles],
  );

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

  const errorBanner =
    runtimeDiscoveryError || runtimeDefinitionsError || executableQueryError ? (
      <RuntimeErrorsBanner
        runtimeDiscoveryError={runtimeDiscoveryError}
        runtimeDefinitionsError={runtimeDefinitionsError}
        executableQueryError={executableQueryError}
        disabled={disabled}
        isCheckingExecutables={isCheckingExecutables}
        isLoadingRuntimeDefinitions={isLoadingRuntimeDefinitions}
        isCheckingValidation={executableValidation.checkingRuntimeKinds.length > 0}
        onCheckAgain={onCheckAgain}
        onRetryRuntimeDefinitions={onRetryRuntimeDefinitions}
        onRetryExecutableValidation={() => {
          void executableValidation.refetch();
        }}
      />
    ) : null;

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
  const isCheckingKind =
    isCheckingExecutables || executableValidation.checkingRuntimeKinds.includes(kind);

  return (
    <div className="grid h-full min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[248px_minmax(0,1fr)] lg:grid-rows-1">
      <RuntimeKindSidebar
        sortedRuntimeDefinitions={sortedRuntimeDefinitions}
        selectedKind={kind}
        selectedProfileId={selectedProfileId}
        selectedKindLabel={selectedDefinition.label}
        effectiveProfiles={effectiveProfiles}
        validationByProfileId={validation.byProfileId}
        supportsRuntimeProfiles={supportsRuntimeProfiles}
        disabled={disabled}
        onSelectKind={(nextKind) => {
          lastFocusedRuntimeKind.current = null;
          setSelectedRuntimeKind(nextKind);
        }}
        onSelectProfile={(nextKind, profileId) => {
          lastFocusedRuntimeKind.current = null;
          setSelectedRuntimeKind(nextKind);
          setSelectedProfileIdByKind((current) => ({ ...current, [nextKind]: profileId }));
        }}
        onAddProfile={(nextProfile) => {
          setAutofocusNameProfileId(nextProfile.id);
          updateProfiles((current) => [...current, nextProfile]);
          setSelectedProfileIdByKind((current) => ({ ...current, [kind]: nextProfile.id }));
        }}
        agentRuntimes={agentRuntimes}
      />
      <div
        id={`agent-runtime-panel-${kind}`}
        role="tabpanel"
        aria-labelledby={`agent-runtime-tab-${kind}`}
        className="flex min-h-0 min-w-0 flex-col overflow-hidden"
      >
        {selectedProfile ? (
          <RuntimeProfileEditor
            key={selectedProfile.id}
            profile={selectedProfile}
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
            onFocusExecutableHandled={() => {
              lastFocusedRuntimeKind.current = kind;
              if (focusRequest?.runtimeKind === kind) {
                onFocusRequestHandled?.(focusRequest);
              }
            }}
            onUpdateProfile={(updater) =>
              updateProfiles((current) =>
                current.map((entry) => (entry.id === selectedProfile.id ? updater(entry) : entry)),
              )
            }
            onRemoveProfile={
              isDefaultRuntimeProfileId(kind, selectedProfile.id)
                ? undefined
                : () => {
                    updateProfiles((current) =>
                      current.filter((entry) => entry.id !== selectedProfile.id),
                    );
                    setSelectedProfileIdByKind((current) => ({ ...current, [kind]: kind }));
                  }
            }
            onCheckAgain={() => void onCheckAgain()}
            errorBanner={errorBanner}
            policySection={
              <div className="space-y-4 border-t border-border pt-6">
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold text-foreground">
                    {selectedDefinition.label} permissions
                  </h4>
                  {supportsRuntimeProfiles ? (
                    <p className="text-xs text-muted-foreground">
                      Applies to all {selectedDefinition.label} runtime profiles.
                    </p>
                  ) : null}
                </div>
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
              </div>
            }
          />
        ) : null}
      </div>
    </div>
  );
}

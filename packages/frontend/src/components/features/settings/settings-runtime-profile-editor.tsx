import {
  isDefaultRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeProfileSettings,
  type RuntimeProfileVariable,
} from "@openducktor/contracts";
import { RUNTIME_PROFILE_RULES } from "@openducktor/core";
import type { RuntimeExecutableValidationResult } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { type ReactElement, type ReactNode, useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProfileModelSelection } from "./settings-runtime-models";
import { RuntimeProfileModels } from "./settings-runtime-profile-models";
import { runtimeExecutableResultForPath } from "@/state/operations/runtime-executables/runtime-executable-validation";
import { RuntimeProfileArgumentsEditor } from "./settings-runtime-profile-arguments-editor";
import {
  RuntimeProfileEnvironmentEditor,
  type RuntimeProfileEnvironmentSlice,
} from "./settings-runtime-profile-environment-editor";
import {
  RuntimeProfileExecutableField,
  RuntimeProfileHeader,
  RuntimeProfileLoginFolderField,
} from "./settings-runtime-profile-fields";
import type { RuntimeProfileValidation } from "./settings-runtime-profiles-model";

type RuntimeProfileEditorSlice = RuntimeProfileEnvironmentSlice & {
  readonly supportsRuntimeProfiles: boolean;
  readonly runnerId?: string | null;
};

type ProfileEditorProps = {
  modelSelection?: ProfileModelSelection | undefined;
  profile: RuntimeProfileSettings;
  profileValidation: RuntimeProfileValidation;
  definition: RuntimeDescriptor;
  runtimeProfiles: RuntimeProfileEditorSlice;
  executableResults: RuntimeExecutableValidationResult[];
  isCheckingExecutable: boolean;
  disabled: boolean;
  focusExecutable?: boolean;
  shouldAutofocusName?: boolean;
  onNameAutofocused?: (() => void) | undefined;
  onFocusExecutableHandled?: () => void;
  onUpdateProfile: (updater: (current: RuntimeProfileSettings) => RuntimeProfileSettings) => void;
  onRemoveProfile?: (() => void) | undefined;
  onCheckAgain: () => void;
  errorBanner?: ReactNode;
  policySection: ReactNode;
};

export function RuntimeProfileEditor({
  modelSelection,
  profile,
  profileValidation,
  definition,
  runtimeProfiles,
  executableResults,
  isCheckingExecutable,
  disabled,
  focusExecutable = false,
  shouldAutofocusName = false,
  onNameAutofocused,
  onFocusExecutableHandled,
  onUpdateProfile,
  onRemoveProfile,
  onCheckAgain,
  errorBanner,
  policySection,
}: ProfileEditorProps): ReactElement {
  const { supportsRuntimeProfiles } = runtimeProfiles;
  const isDefault = isDefaultRuntimeProfileId(profile.runtimeKind, profile.id);
  const rules = RUNTIME_PROFILE_RULES[profile.runtimeKind];
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!shouldAutofocusName) return;
    const input = nameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
    onNameAutofocused?.();
  }, [shouldAutofocusName, onNameAutofocused]);

  const result = runtimeExecutableResultForPath(
    profile.runtimeKind,
    profile.executablePath,
    executableResults,
  );
  const showInvalidState = !isCheckingExecutable && result?.ok === false;
  const baseId = isDefault
    ? `runtime-executable-${profile.runtimeKind}`
    : `runtime-profile-${profile.id}`;
  const profileNameError = profileValidation.nameError;

  const updateEnvironment = (
    updater: (current: RuntimeProfileVariable[]) => RuntimeProfileVariable[],
  ): void => {
    onUpdateProfile((current) => ({
      ...current,
      environment: updater(current.environment),
    }));
  };

  const updateArguments = (updater: (current: string[]) => string[]): void => {
    onUpdateProfile((current) => ({
      ...current,
      arguments: updater(current.arguments),
    }));
  };

  return (
    <section
      className="@container flex min-h-0 w-full flex-1 flex-col [@media(max-height:43rem)]:overflow-y-auto [overflow-anchor:none]"
      aria-labelledby={`${baseId}-title`}
      data-runtime-profile-editor={profile.id}
    >
      <RuntimeProfileHeader
        baseId={baseId}
        profile={profile}
        definition={definition}
        isDefault={isDefault}
        result={result}
        isCheckingExecutable={isCheckingExecutable}
        showInvalidState={showInvalidState}
        disabled={disabled}
        onEnabledChange={(enabled) => onUpdateProfile((current) => ({ ...current, enabled }))}
        onRemoveProfile={onRemoveProfile}
      />
      {errorBanner}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 @max-[38rem]:px-3 [overflow-anchor:none] [@media(max-height:43rem)]:flex-none [@media(max-height:43rem)]:overflow-visible">
        <div className="flex flex-col gap-4 py-5 @max-[38rem]:py-3">
          <div
            className={
              supportsRuntimeProfiles
                ? "grid items-start gap-4 @min-[32rem]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
                : undefined
            }
          >
            {supportsRuntimeProfiles ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${baseId}-name`}>Profile name</Label>
                <Input
                  ref={nameInputRef}
                  id={`${baseId}-name`}
                  value={profile.name}
                  disabled={disabled}
                  maxLength={64}
                  aria-invalid={Boolean(profileNameError)}
                  aria-describedby={profileNameError ? `${baseId}-name-error` : undefined}
                  placeholder={`${definition.label} profile name`}
                  className="aria-[invalid=true]:border-destructive"
                  onChange={(event) => {
                    const name = event.currentTarget.value;
                    onUpdateProfile((current) => ({ ...current, name }));
                  }}
                />
                {profileNameError ? (
                  <p id={`${baseId}-name-error`} role="alert" className="text-xs text-destructive">
                    {profileNameError}
                  </p>
                ) : null}
              </div>
            ) : null}

            <RuntimeProfileExecutableField
              runnerId={runtimeProfiles.runnerId}
              baseId={baseId}
              profile={profile}
              definition={definition}
              isDefault={isDefault}
              focusExecutable={focusExecutable}
              onFocusExecutableHandled={onFocusExecutableHandled}
              result={result}
              isCheckingExecutable={isCheckingExecutable}
              showInvalidState={showInvalidState}
              disabled={disabled}
              onExecutablePathChange={(executablePath) =>
                onUpdateProfile((current) => ({ ...current, executablePath }))
              }
              onCheckAgain={onCheckAgain}
            />
          </div>
          {supportsRuntimeProfiles ? (
            <RuntimeProfileLoginFolderField
              runnerId={runtimeProfiles.runnerId}
              baseId={baseId}
              profile={profile}
              isDefault={isDefault}
              definition={definition}
              disabled={disabled}
              onLoginFolderChange={(loginFolder) =>
                onUpdateProfile((current) => ({ ...current, loginFolder }))
              }
            />
          ) : (
            <p className="rounded-md border border-border bg-well-60 px-3 py-2 text-xs text-muted-foreground">
              The connected host does not support named runtime profiles. Update the host to add
              profiles, login folders, environment variables, or launch arguments.
            </p>
          )}
        </div>

        {supportsRuntimeProfiles && modelSelection ? (
          <RuntimeProfileModels
            selection={modelSelection}
            profile={profile}
            disabled={disabled}
            onUpdateProfile={onUpdateProfile}
          />
        ) : null}
        <div className="flex flex-col gap-6 pt-6">
          {supportsRuntimeProfiles ? (
            <>
              <RuntimeProfileEnvironmentEditor
                baseId={baseId}
                profile={profile}
                rowErrorsByIndex={profileValidation.environmentRowErrorsByIndex}
                rowInvalidFieldByIndex={profileValidation.environmentRowInvalidFieldByIndex}
                runtimeProfiles={runtimeProfiles}
                disabled={disabled}
                onUpdateEnvironment={updateEnvironment}
              />

              <RuntimeProfileArgumentsEditor
                baseId={baseId}
                runtimeKind={profile.runtimeKind}
                acceptsArguments={rules.acceptsArguments}
                argumentsList={profile.arguments}
                rowErrorsByIndex={profileValidation.argumentRowErrorsByIndex}
                disabled={disabled}
                onUpdateArguments={updateArguments}
              />
            </>
          ) : null}

          <div className="space-y-4 not-first:border-t not-first:border-border not-first:pt-6">
            {supportsRuntimeProfiles ? (
              <h4 className="text-sm font-semibold text-foreground">
                Permissions for all {definition.label} profiles
              </h4>
            ) : null}
            {policySection}
          </div>
        </div>
      </div>
    </section>
  );
}

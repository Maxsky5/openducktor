import {
  type RuntimeProfileId,
  type RuntimeProfileSettings,
  type RuntimeProfileVariable,
} from "@openducktor/contracts";
import { Lock, RotateCcw, X } from "lucide-react";
import { type ReactElement, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  type ActiveRuntimeProfileEnvironmentRow,
  isSavedEmptyOrdinaryVariable,
  isSavedSecretVariable,
  type PendingRuntimeProfileSecrets,
  type RuntimeProfileEnvironmentInvalidField,
} from "./settings-runtime-profiles-model";
import { RuntimeProfileListField } from "./settings-runtime-profile-fields";
import { useStableRowKeys } from "./settings-runtime-profile-row-keys";

export type RuntimeProfileEnvironmentSlice = {
  readonly baseline: readonly RuntimeProfileSettings[] | undefined;
  readonly pendingSecrets: PendingRuntimeProfileSecrets;
  readonly setSecretValue: (
    profileId: RuntimeProfileId,
    variableName: string,
    value: string,
  ) => void;
  readonly clearSecretDraft: (profileId: RuntimeProfileId, variableName: string) => void;
  readonly setActiveIncompleteEnvironmentRow: (
    row: ActiveRuntimeProfileEnvironmentRow | null,
  ) => void;
};

type EnvironmentEditorProps = {
  baseId: string;
  profile: RuntimeProfileSettings;
  rowErrorsByIndex: Readonly<Record<number, string>>;
  rowInvalidFieldByIndex: Readonly<Record<number, RuntimeProfileEnvironmentInvalidField>>;
  runtimeProfiles: RuntimeProfileEnvironmentSlice;
  disabled: boolean;
  onUpdateEnvironment: (
    updater: (current: RuntimeProfileVariable[]) => RuntimeProfileVariable[],
  ) => void;
};

type SecretValueInputProps = {
  id: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  variableName: string;
  savedSecret: boolean;
  hasDraftReplacement: boolean;
  secretDraftValue: string;
  invalid: boolean;
  disabled: boolean;
  onSecretDraftChange: (value: string) => void;
  onKeepSaved: () => void;
};

function SecretValueInput({
  id,
  inputRef,
  variableName,
  savedSecret,
  hasDraftReplacement,
  secretDraftValue,
  invalid,
  disabled,
  onSecretDraftChange,
  onKeepSaved,
}: SecretValueInputProps): ReactElement {
  const hasName = variableName.trim().length > 0;
  const variableLabel = variableName || "variable";
  const showResetButton = savedSecret && hasDraftReplacement;
  const placeholder = !hasName
    ? "Enter variable name first"
    : savedSecret
      ? "Saved in keychain · type to replace"
      : "Secret value";

  return (
    <div className="relative min-w-0 flex-1">
      <Lock
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2",
          hasName ? "text-muted-foreground" : "text-muted-foreground/50",
        )}
      />
      <Input
        ref={inputRef}
        id={id}
        type="password"
        autoComplete="off"
        aria-label={`Secret value for ${variableLabel}`}
        aria-invalid={invalid}
        value={hasDraftReplacement ? secretDraftValue : ""}
        disabled={disabled || !hasName}
        placeholder={placeholder}
        className={cn(
          "pl-8 font-mono text-xs placeholder:font-sans aria-[invalid=true]:border-destructive",
          showResetButton && "pr-8",
        )}
        onChange={(event) => onSecretDraftChange(event.currentTarget.value)}
      />
      {showResetButton ? (
        <button
          type="button"
          aria-label={`Keep saved secret for ${variableLabel}`}
          title="Keep saved secret"
          disabled={disabled}
          className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          onClick={onKeepSaved}
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

type EnvironmentRowProps = {
  baseId: string;
  profile: RuntimeProfileSettings;
  entry: RuntimeProfileVariable;
  index: number;
  /** The place of the row in its list, from 1. Variables and secrets each count from 1. */
  position: number;
  rowError: string | null;
  invalidField: RuntimeProfileEnvironmentInvalidField | undefined;
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined;
  profileSecrets: Record<string, string>;
  disabled: boolean;
  shouldFocusName: boolean;
  onNameFocused: () => void;
  onRowFocusActive: () => void;
  onRowFocusLeave: () => void;
  onNameChange: (nextName: string) => void;
  onOrdinaryValueChange: (nextValue: string) => void;
  onKeepSaved: () => void;
  onSecretDraftChange: (value: string) => void;
  onRemove: () => void;
};

const resolveEnvironmentRowViewState = ({
  profileId,
  entry,
  rowError,
  invalidField,
  baselineProfiles,
  profileSecrets,
}: {
  profileId: RuntimeProfileId;
  entry: RuntimeProfileVariable;
  rowError: string | null;
  invalidField: RuntimeProfileEnvironmentInvalidField | undefined;
  baselineProfiles: readonly RuntimeProfileSettings[] | undefined;
  profileSecrets: Record<string, string>;
}) => {
  const savedSecret =
    entry.secret && isSavedSecretVariable(baselineProfiles, profileId, entry.name);
  const secretDraftValue = profileSecrets[entry.name] ?? "";
  const hasDraftReplacement =
    entry.secret && Object.hasOwn(profileSecrets, entry.name) && secretDraftValue.length > 0;
  const savedEmptyOrdinary =
    !entry.secret &&
    entry.name.trim().length > 0 &&
    entry.value.length === 0 &&
    isSavedEmptyOrdinaryVariable(baselineProfiles, profileId, entry.name);
  return {
    savedSecret,
    secretDraftValue,
    hasDraftReplacement,
    savedEmptyOrdinary,
    nameInvalid: rowError !== null && invalidField === "name",
    valueInvalid: rowError !== null && invalidField === "value",
    kindLabel: entry.secret ? "secret" : "variable",
  };
};

function EnvironmentVariableRow({
  baseId,
  profile,
  entry,
  index,
  position,
  rowError,
  invalidField,
  baselineProfiles,
  profileSecrets,
  disabled,
  shouldFocusName,
  onNameFocused,
  onRowFocusActive,
  onRowFocusLeave,
  onNameChange,
  onOrdinaryValueChange,
  onKeepSaved,
  onSecretDraftChange,
  onRemove,
}: EnvironmentRowProps): ReactElement {
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const valueInputRef = useRef<HTMLInputElement | null>(null);
  const rowBlurredRef = useRef(false);

  useEffect(() => {
    if (!shouldFocusName) return;
    const input = nameInputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView?.({ block: "nearest" });
    }
    onNameFocused();
  }, [shouldFocusName, onNameFocused]);

  const {
    savedSecret,
    secretDraftValue,
    hasDraftReplacement,
    savedEmptyOrdinary,
    nameInvalid,
    valueInvalid,
    kindLabel,
  } = resolveEnvironmentRowViewState({
    profileId: profile.id,
    entry,
    rowError,
    invalidField,
    baselineProfiles,
    profileSecrets,
  });
  const rowId = `${baseId}-env-${index}`;

  return (
    <div
      className="flex flex-col gap-1"
      onFocus={() => {
        if (!rowBlurredRef.current && !savedEmptyOrdinary) {
          onRowFocusActive();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          rowBlurredRef.current = true;
          onRowFocusLeave();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          ref={nameInputRef}
          id={`${rowId}-name`}
          aria-label={entry.secret ? "Secret name" : "Variable name"}
          aria-invalid={nameInvalid}
          value={entry.name}
          disabled={disabled}
          placeholder={entry.secret ? "SECRET_NAME" : "VARIABLE_NAME"}
          className="w-44 shrink-0 font-mono text-xs placeholder:font-sans aria-[invalid=true]:border-destructive"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              valueInputRef.current?.focus({ preventScroll: true });
            }
          }}
          onChange={(event) => onNameChange(event.currentTarget.value)}
        />

        {entry.secret ? (
          <SecretValueInput
            id={`${rowId}-value`}
            inputRef={valueInputRef}
            variableName={entry.name}
            savedSecret={savedSecret}
            hasDraftReplacement={hasDraftReplacement}
            secretDraftValue={secretDraftValue}
            invalid={valueInvalid}
            disabled={disabled}
            onSecretDraftChange={onSecretDraftChange}
            onKeepSaved={onKeepSaved}
          />
        ) : (
          <Input
            ref={valueInputRef}
            id={`${rowId}-value`}
            aria-label={`Value for ${entry.name || "variable"}`}
            aria-invalid={valueInvalid}
            value={entry.value}
            disabled={disabled}
            placeholder="Value"
            className="min-w-0 flex-1 font-mono text-xs placeholder:font-sans aria-[invalid=true]:border-destructive"
            onChange={(event) => onOrdinaryValueChange(event.currentTarget.value)}
          />
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-destructive"
          aria-label={`Remove ${kindLabel} ${entry.name || position}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X className="size-4" />
        </Button>
      </div>
      {rowError ? (
        <p role="alert" className="text-xs text-destructive dark:text-destructive-muted">
          {rowError}
        </p>
      ) : null}
    </div>
  );
}

export function RuntimeProfileEnvironmentEditor({
  baseId,
  profile,
  rowErrorsByIndex,
  rowInvalidFieldByIndex,
  runtimeProfiles,
  disabled,
  onUpdateEnvironment,
}: EnvironmentEditorProps): ReactElement {
  const {
    baseline: baselineProfiles,
    pendingSecrets,
    setSecretValue: onSetSecretValue,
    clearSecretDraft: onClearSecretDraft,
    setActiveIncompleteEnvironmentRow: onActiveEnvironmentRowChange,
  } = runtimeProfiles;
  const { pairRows, appendKey, removeKeyAt } = useStableRowKeys(
    profile.environment.length,
    `${baseId}-env`,
  );
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const clearFocusIndex = useCallback(() => setFocusIndex(null), []);
  useEffect(() => () => onActiveEnvironmentRowChange(null), [onActiveEnvironmentRowChange]);
  const profileSecrets = pendingSecrets[profile.id] ?? {};
  const rows = pairRows(profile.environment);
  const ordinaryRows = rows.filter(({ item }) => !item.secret);
  const secretRows = rows.filter(({ item }) => item.secret);

  const handleAddEntry = (secret: boolean): void => {
    const nextIndex = profile.environment.length;
    appendKey();
    setFocusIndex(nextIndex);
    onActiveEnvironmentRowChange({ profileId: profile.id, index: nextIndex });
    onUpdateEnvironment((current) => [
      ...current,
      secret ? { name: "", secret: true } : { name: "", secret: false, value: "" },
    ]);
  };

  const handleRenameVariable = (
    entry: RuntimeProfileVariable,
    index: number,
    nextName: string,
  ): void => {
    const prevName = entry.name;
    if (entry.secret && prevName !== nextName && Object.hasOwn(profileSecrets, prevName)) {
      const prevVal = profileSecrets[prevName] ?? "";
      onClearSecretDraft(profile.id, prevName);
      if (nextName) {
        onSetSecretValue(profile.id, nextName, prevVal);
      }
    }
    onUpdateEnvironment((current) =>
      current.map((item, idx) => (idx === index ? { ...item, name: nextName } : item)),
    );
  };

  const handleRemoveVariable = (entry: RuntimeProfileVariable, index: number): void => {
    if (entry.secret && entry.name) {
      onClearSecretDraft(profile.id, entry.name);
    }
    setFocusIndex(null);
    onActiveEnvironmentRowChange(null);
    removeKeyAt(index);
    onUpdateEnvironment((current) => current.filter((_, idx) => idx !== index));
  };

  const renderRows = (sectionRows: typeof rows): ReactElement => (
    <div className="flex flex-col gap-2">
      {sectionRows.map(({ item: entry, rowKey, index }, position) => (
        <EnvironmentVariableRow
          key={rowKey}
          baseId={baseId}
          profile={profile}
          entry={entry}
          index={index}
          position={position + 1}
          rowError={rowErrorsByIndex[index] ?? null}
          invalidField={rowInvalidFieldByIndex[index]}
          baselineProfiles={baselineProfiles}
          profileSecrets={profileSecrets}
          disabled={disabled}
          shouldFocusName={focusIndex === index}
          onNameFocused={clearFocusIndex}
          onRowFocusActive={() => onActiveEnvironmentRowChange({ profileId: profile.id, index })}
          onRowFocusLeave={() => onActiveEnvironmentRowChange(null)}
          onNameChange={(nextName) => handleRenameVariable(entry, index, nextName)}
          onOrdinaryValueChange={(nextValue) =>
            onUpdateEnvironment((current) =>
              current.map((item, idx) =>
                idx === index && !item.secret ? { ...item, value: nextValue } : item,
              ),
            )
          }
          onKeepSaved={() => {
            onClearSecretDraft(profile.id, entry.name);
          }}
          onSecretDraftChange={(value) => {
            if (!entry.name) return;
            if (value.length === 0) {
              onClearSecretDraft(profile.id, entry.name);
            } else {
              onSetSecretValue(profile.id, entry.name, value);
            }
          }}
          onRemove={() => handleRemoveVariable(entry, index)}
        />
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <RuntimeProfileListField
        title="Environment variables"
        description="Saved in settings and passed to the harness process."
        actionLabel="Add variable"
        count={ordinaryRows.length}
        disabled={disabled}
        onAdd={() => handleAddEntry(false)}
      >
        {renderRows(ordinaryRows)}
      </RuntimeProfileListField>

      <RuntimeProfileListField
        title="Secrets"
        description="OpenDucktor keeps these values in a secret store. Settings and logs hide them."
        actionLabel="Add secret"
        count={secretRows.length}
        disabled={disabled}
        onAdd={() => handleAddEntry(true)}
      >
        {renderRows(secretRows)}
      </RuntimeProfileListField>
    </div>
  );
}

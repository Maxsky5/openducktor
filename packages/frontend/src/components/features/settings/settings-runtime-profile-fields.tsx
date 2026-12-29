import type {
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import { RUNTIME_PROFILE_RULES } from "@openducktor/core";
import type { RuntimeExecutableValidationResult } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { FolderOpen, Info, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { RuntimeStatusBadge, RuntimeStatusMessage } from "./runtime-executable-panel";
import { executableDirectory } from "./settings-runtime-profiles-model";

const LOGIN_FOLDER_COMMANDS = {
  claude: "claude auth login",
  codex: "codex login",
  opencode: null,
  antigravity: null,
} as const satisfies Record<RuntimeKind, string | null>;

const resolveLoginFolderGuidance = (
  kind: RuntimeKind,
): { variableName: string; commandExample: string } | null => {
  const variableName = RUNTIME_PROFILE_RULES[kind].loginFolderVariable;
  const command = LOGIN_FOLDER_COMMANDS[kind];
  if (!variableName || !command) return null;
  return {
    variableName,
    commandExample: `${variableName}=<folder> ${command}`,
  };
};

const SHARED_LOGIN_NOTICES = {
  claude: null,
  codex: null,
  opencode: "OpenCode profiles on the same computer share sign-in and history.",
  antigravity: "Antigravity profiles on the same computer share a login.",
} as const satisfies Record<RuntimeKind, string | null>;

type RuntimeProfileListFieldProps = {
  title: string;
  description: string;
  actionLabel: string;
  count: number;
  disabled: boolean;
  onAdd: () => void;
  children?: ReactNode;
};

export function RuntimeProfileListField({
  title,
  description,
  actionLabel,
  count,
  disabled,
  onAdd,
  children,
}: RuntimeProfileListFieldProps): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {count > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-mr-2 shrink-0"
            disabled={disabled}
            onClick={onAdd}
          >
            <Plus data-icon="inline-start" className="size-3.5" />
            {actionLabel}
          </Button>
        ) : null}
      </div>

      {count === 0 ? (
        <button
          type="button"
          disabled={disabled}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-muted-foreground/40 px-3 text-sm text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          onClick={onAdd}
        >
          <Plus className="size-4" aria-hidden="true" />
          {actionLabel}
        </button>
      ) : (
        children
      )}
    </div>
  );
}

type RuntimeProfileHeaderProps = {
  baseId: string;
  profile: RuntimeProfileSettings;
  definition: RuntimeDescriptor;
  isDefault: boolean;
  result: RuntimeExecutableValidationResult | undefined;
  isCheckingExecutable: boolean;
  showInvalidState: boolean;
  disabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onRemoveProfile?: (() => void) | undefined;
};

export function RuntimeProfileHeader({
  baseId,
  profile,
  definition,
  isDefault,
  result,
  isCheckingExecutable,
  showInvalidState,
  disabled,
  onEnabledChange,
  onRemoveProfile,
}: RuntimeProfileHeaderProps): ReactElement {
  const title = profile.name.trim() || definition.label;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3 @max-[31rem]:gap-y-2 @max-[31rem]:px-3">
      <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2">
        <span
          data-runtime-logo={isDefault ? profile.runtimeKind : undefined}
          className="flex size-5 shrink-0 items-center justify-center text-foreground"
        >
          <AgentRuntimeIcon runtimeKind={profile.runtimeKind} className="size-5" />
        </span>
        <h3
          id={`${baseId}-title`}
          title={title}
          className="truncate text-base font-semibold text-foreground"
        >
          {title}
        </h3>
        {isDefault ? (
          <Badge variant="secondary" className="@max-[38rem]:hidden">
            Default
          </Badge>
        ) : null}
        <RuntimeStatusBadge
          result={result}
          isChecking={isCheckingExecutable}
          showInvalidState={showInvalidState}
          enabled={profile.enabled}
        />
      </div>

      <div className="flex min-h-8 items-center gap-3">
        <div className="flex items-center gap-2">
          <Label
            htmlFor={`${baseId}-enabled`}
            className="text-sm font-normal text-muted-foreground @max-[31rem]:sr-only"
          >
            Enabled
          </Label>
          <Switch
            id={`${baseId}-enabled`}
            title={`Enable ${title}`}
            checked={profile.enabled}
            disabled={disabled}
            onCheckedChange={onEnabledChange}
          />
        </div>
        {!isDefault && onRemoveProfile ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={disabled}
            onClick={onRemoveProfile}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" className="size-3.5" />
            <span className="@max-[46rem]:sr-only">Remove</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type RuntimeProfileExecutableFieldProps = {
  runnerId: string | null | undefined;
  baseId: string;
  profile: RuntimeProfileSettings;
  definition: RuntimeDescriptor;
  isDefault: boolean;
  focusExecutable: boolean;
  onFocusExecutableHandled: (() => void) | undefined;
  result: RuntimeExecutableValidationResult | undefined;
  isCheckingExecutable: boolean;
  showInvalidState: boolean;
  disabled: boolean;
  onExecutablePathChange: (executablePath: string) => void;
  onCheckAgain: () => void;
};

export function RuntimeProfileExecutableField({
  runnerId,
  baseId,
  profile,
  definition,
  isDefault,
  focusExecutable,
  onFocusExecutableHandled,
  result,
  isCheckingExecutable,
  showInvalidState,
  disabled,
  onExecutablePathChange,
  onCheckAgain,
}: RuntimeProfileExecutableFieldProps): ReactElement {
  const [pickerOpen, setPickerOpen] = useState(false);
  const inputInvalid = profile.enabled && showInvalidState;
  const executableInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!focusExecutable) return;
    const input = executableInputRef.current;
    if (!input) return;
    input.focus();
    onFocusExecutableHandled?.();
  }, [focusExecutable, onFocusExecutableHandled]);

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={baseId}>Executable path</Label>
      <div className="flex items-center gap-2">
        <Input
          ref={executableInputRef}
          id={baseId}
          value={profile.executablePath}
          title={profile.executablePath}
          disabled={disabled}
          aria-invalid={inputInvalid}
          aria-describedby={`${baseId}-status`}
          placeholder={`Path to ${definition.label}`}
          className="flex-1 font-mono text-xs placeholder:font-sans aria-[invalid=true]:border-destructive"
          onChange={(event) => onExecutablePathChange(event.currentTarget.value)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => setPickerOpen(true)}
        >
          <FolderOpen data-icon="inline-start" />
          Browse
        </Button>
      </div>
      <div
        data-runtime-status-row={isDefault ? profile.runtimeKind : undefined}
        className="flex items-center justify-between gap-2 pt-0.5"
      >
        <p
          id={`${baseId}-status`}
          className={cn(
            "min-w-0 flex-1 text-xs",
            inputInvalid ? "text-destructive" : "text-muted-foreground",
          )}
          aria-live="polite"
        >
          <RuntimeStatusMessage
            result={result}
            isChecking={isCheckingExecutable}
            showInvalidState={showInvalidState}
            enabled={profile.enabled}
          />
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2 h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={disabled || isCheckingExecutable}
          onClick={onCheckAgain}
        >
          <RefreshCw
            data-icon="inline-start"
            className={cn("size-3.5", isCheckingExecutable && "animate-spin")}
          />
          {isCheckingExecutable ? "Checking…" : "Check again"}
        </Button>
      </div>
      <FolderPickerDialog
        runnerId={runnerId}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title="Choose coding agent executable"
        description="Select the exact executable file that OpenDucktor must use."
        confirmLabel="Use executable"
        selectionMode="file"
        initialPath={executableDirectory(profile.executablePath) || undefined}
        onConfirm={(path) => {
          onExecutablePathChange(path);
          setPickerOpen(false);
        }}
      />
    </div>
  );
}

type RuntimeProfileLoginFolderFieldProps = {
  runnerId: string | null | undefined;
  baseId: string;
  profile: RuntimeProfileSettings;
  isDefault: boolean;
  definition: RuntimeDescriptor;
  disabled: boolean;
  onLoginFolderChange: (loginFolder: string | null) => void;
};

export function RuntimeProfileLoginFolderField({
  runnerId,
  baseId,
  profile,
  isDefault,
  definition,
  disabled,
  onLoginFolderChange,
}: RuntimeProfileLoginFolderFieldProps): ReactElement | null {
  const [pickerOpen, setPickerOpen] = useState(false);
  if (isDefault && !profile.loginFolder) return null;

  const loginGuidance = resolveLoginFolderGuidance(profile.runtimeKind);
  const sharedLogin = SHARED_LOGIN_NOTICES[profile.runtimeKind];

  if (!loginGuidance) {
    if (!sharedLogin) return null;
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Info className="size-4 shrink-0" aria-hidden="true" />
        <p>{sharedLogin}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${baseId}-login-folder`}>
        Login folder <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Input
            id={`${baseId}-login-folder`}
            value={profile.loginFolder ?? ""}
            disabled={disabled}
            placeholder={`Default ${definition.label} login`}
            className={cn(
              "font-mono text-xs placeholder:font-sans",
              profile.loginFolder ? "pr-8" : "",
            )}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              onLoginFolderChange(raw.trim().length > 0 ? raw : null);
            }}
          />
          {profile.loginFolder ? (
            <button
              type="button"
              aria-label="Clear login folder"
              disabled={disabled}
              className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              onClick={() => onLoginFolderChange(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => setPickerOpen(true)}
        >
          <FolderOpen data-icon="inline-start" />
          Browse
        </Button>
      </div>
      {profile.loginFolder && (
        <p className="text-xs text-muted-foreground">
          Sign in on this runner with{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {loginGuidance.commandExample}
          </code>
        </p>
      )}
      <FolderPickerDialog
        runnerId={runnerId}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title={`Choose ${definition.label} login folder`}
        description={`Select the folder prepared with ${loginGuidance.variableName}.`}
        confirmLabel="Use folder"
        selectionMode="directory"
        initialPath={profile.loginFolder || undefined}
        onConfirm={(path) => {
          onLoginFolderChange(path);
          setPickerOpen(false);
        }}
      />
    </div>
  );
}

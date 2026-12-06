import {
  useWorkflowSettings,
  type WorkflowSettingsData,
} from "@openducktor/frontend-core/queries/workflow-settings";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { AntigravityPolicySettings } from "./settings-antigravity-policy";
import { ClaudePolicySection } from "./settings-claude-policy-section";
import {
  RuntimePolicyCard,
  RuntimePolicyDefault,
  RuntimePolicyInfo,
  RuntimePolicyRoleOverrides,
} from "./settings-runtime-policy-layout";
import {
  type AgentRuntimes,
  resolveCodexEffectivePolicy,
  CODEX_APPROVAL_POLICY_VALUES,
  CODEX_APPROVALS_REVIEWER_VALUES,
  CODEX_SANDBOX_MODE_VALUES,
  type CodexPolicyFields,
  type CodexRoleOverride,
  type CodexRuntimeConfig,
  DEFAULT_CODEX_RUNTIME_POLICY,
  type RuntimeDescriptor,
  type RuntimeKind,
} from "@openducktor/contracts";
import type { AgentRoleDefinition } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import type { RuntimeExecutableValidationState } from "@openducktor/frontend-core/queries/use-runtime-executable-validation";
import { OpenCodePermissionsSettings } from "./settings-opencode-permissions";
import { RuntimeExecutablePanel } from "./runtime-executable-panel";
import type { SettingsContentFocusRequest } from "./settings-deep-link";

type RuntimeExecutableFocusRequest = Extract<
  SettingsContentFocusRequest,
  { kind: "runtime-executable" }
>;

type AgentRuntimesSectionProps = {
  agentRuntimes: AgentRuntimes;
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

type CodexPolicyField = keyof CodexPolicyFields;
type CodexPolicyValuesByField = {
  readonly [Field in CodexPolicyField]: readonly CodexPolicyFields[Field][];
};
type PolicyValueDisplay = {
  label: string;
  description: string;
};

const POLICY_LABELS = {
  sandboxMode: "Sandbox mode",
  approvalPolicy: "Approval prompts",
  approvalsReviewer: "Prompt reviewer",
  commandNetworkAccess: "Command network access",
} satisfies Record<CodexPolicyField, string>;

const VALUE_LABELS: ReadonlyMap<string, string> = new Map([
  ["read-only", "Read-only"],
  ["workspace-write", "Workspace-write"],
  ["danger-full-access", "Danger full access"],
  ["untrusted", "Untrusted"],
  ["on-request", "On request"],
  ["never", "Never"],
  ["user", "User"],
  ["auto_review", "Auto review"],
  ["true", "On"],
  ["false", "Off"],
]);

const VALUE_HELP: ReadonlyMap<string, string> = new Map([
  ["read-only", "Codex can inspect files but cannot change the workspace."],
  ["workspace-write", "Codex can edit files in the workspace while keeping sandbox boundaries."],
  ["danger-full-access", "Codex runs without sandbox boundaries. Use only for trusted tasks."],
  ["untrusted", "Codex asks before writes or commands that need trust."],
  ["on-request", "Codex asks when it decides a command needs approval."],
  ["never", "Codex does not ask for approval prompts."],
  ["user", "Approval prompts go to the user."],
  ["auto_review", "Eligible prompts go through Codex automatic review."],
  ["true", "Allow network for commands in sandboxed Codex turns."],
  ["false", "Keep command network blocked in sandboxed Codex turns."],
]);

const FEATURE_HELP = {
  sandboxMode:
    "Choose the filesystem sandbox Codex starts with. Use danger-full-access only when this repository and task are trusted.",
  approvalPolicy:
    "Choose when Codex asks before proceeding. Never removes approval prompts and requires acknowledgement before saving.",
  approvalsReviewer:
    "Choose who reviews approval prompts. This setting is ignored while approval policy is never.",
  commandNetworkAccess:
    "Allow commands launched by Codex inside sandboxed turns to use the network. Danger full access is unrestricted.",
} satisfies Record<CodexPolicyField, string>;

const FEATURE_FIELDS: CodexPolicyField[] = [
  "sandboxMode",
  "approvalPolicy",
  "approvalsReviewer",
  "commandNetworkAccess",
];

const INHERIT_ROLE_OVERRIDE_VALUE = "__inherit__";
const CODEX_POLICY_VALUES_BY_FIELD: CodexPolicyValuesByField = {
  sandboxMode: CODEX_SANDBOX_MODE_VALUES,
  approvalPolicy: CODEX_APPROVAL_POLICY_VALUES,
  approvalsReviewer: CODEX_APPROVALS_REVIEWER_VALUES,
  commandNetworkAccess: [false, true],
};

const defaultValuesForField = <Field extends CodexPolicyField>(
  field: Field,
): readonly CodexPolicyFields[Field][] => CODEX_POLICY_VALUES_BY_FIELD[field];

const sortRuntimeDefinitionsForSettings = (
  runtimeDefinitions: RuntimeDescriptor[],
): RuntimeDescriptor[] => {
  return runtimeDefinitions.toSorted((left, right) => {
    if (left.kind === "opencode") {
      return -1;
    }
    if (right.kind === "opencode") {
      return 1;
    }
    return left.label.localeCompare(right.label);
  });
};

const codexConfigWithDefaults = (config: CodexRuntimeConfig): CodexRuntimeConfig => ({
  enabled: config.enabled,
  executablePath: config.executablePath,
  defaults: { ...DEFAULT_CODEX_RUNTIME_POLICY, ...config.defaults },
  roleOverrides: config.roleOverrides ?? {},
});

const removeUndefinedFields = (override: CodexRoleOverride): Partial<CodexPolicyFields> => {
  const fields: Partial<CodexPolicyFields> = {};
  if (override.sandboxMode !== undefined) {
    fields.sandboxMode = override.sandboxMode;
  }
  if (override.approvalPolicy !== undefined) {
    fields.approvalPolicy = override.approvalPolicy;
  }
  if (override.approvalsReviewer !== undefined) {
    fields.approvalsReviewer = override.approvalsReviewer;
  }
  if (override.commandNetworkAccess !== undefined) {
    fields.commandNetworkAccess = override.commandNetworkAccess;
  }
  return fields;
};

const policyValueDisplay = (value: string | boolean): PolicyValueDisplay => {
  const key = String(value);
  const label = VALUE_LABELS.get(key);
  const description = VALUE_HELP.get(key);
  if (!label || !description) {
    throw new Error(`Unknown Codex policy value: ${key}`);
  }
  return { label, description };
};

const policyValueFromOption = <T extends string | boolean>(
  values: readonly T[],
  nextValue: string,
): T => {
  const selectedValue = values.find((value) => String(value) === nextValue);
  if (selectedValue === undefined) {
    throw new Error(`Unknown Codex policy value: ${nextValue}`);
  }
  return selectedValue;
};

const hasRoleOverrideForField = (config: CodexRuntimeConfig, field: CodexPolicyField): boolean =>
  Object.values(config.roleOverrides).some((override) => override?.[field] !== undefined);

function PolicyValueDropdown<T extends string | boolean>({
  value,
  values,
  disabled,
  labelId,
  onChange,
}: {
  value: T;
  values: readonly T[];
  disabled: boolean;
  labelId: string;
  onChange: (value: T) => void;
}): ReactElement {
  const options = values.map((option) => {
    const display = policyValueDisplay(option);
    return {
      value: String(option),
      label: display.label,
      description: display.description,
    };
  });

  return (
    <div className="flex flex-col gap-1">
      <Combobox
        value={String(value)}
        options={options}
        disabled={disabled}
        triggerAriaLabelledBy={labelId}
        searchPlaceholder="Search options…"
        emptyText="No option found."
        triggerClassName="h-10"
        wrapOptionLabels
        onValueChange={(nextValue) => onChange(policyValueFromOption(values, nextValue))}
      />
    </div>
  );
}

function CodexSettings({
  config,
  disabled,
  requiresDangerAcknowledgement,
  isDangerAcknowledged,
  onDangerAcknowledgedChange,
  onUpdate,
}: {
  config: CodexRuntimeConfig;
  disabled: boolean;
  requiresDangerAcknowledgement: boolean;
  isDangerAcknowledged: boolean;
  onDangerAcknowledgedChange: (acknowledged: boolean) => void;
  onUpdate: (updater: (config: CodexRuntimeConfig) => CodexRuntimeConfig) => void;
}): ReactElement {
  const [openRoleOverrideFields, setOpenRoleOverrideFields] = useState<
    Partial<Record<CodexPolicyField, boolean>>
  >({});

  const updateDefault = <Field extends CodexPolicyField>(
    field: Field,
    value: CodexPolicyFields[Field],
  ) =>
    onUpdate((current) => ({
      ...current,
      defaults: { ...current.defaults, [field]: value },
    }));

  const updateOverride = <Field extends CodexPolicyField>(
    role: AgentRole,
    field: Field,
    value: CodexPolicyFields[Field] | undefined,
  ) =>
    onUpdate((current) => {
      const draftRoleOverride: CodexRoleOverride = { ...current.roleOverrides[role] };
      if (value === undefined) {
        delete draftRoleOverride[field];
      } else {
        draftRoleOverride[field] = value;
      }
      const nextRoleOverride = removeUndefinedFields(draftRoleOverride);
      const nextRoleOverrides = { ...current.roleOverrides };
      if (Object.keys(nextRoleOverride).length === 0) {
        delete nextRoleOverrides[role];
      } else {
        nextRoleOverrides[role] = nextRoleOverride;
      }
      return { ...current, roleOverrides: nextRoleOverrides };
    });

  const updateRoleOverridesEnabled = <Field extends CodexPolicyField>(
    field: Field,
    enabled: boolean,
  ) => {
    setOpenRoleOverrideFields((current) => ({ ...current, [field]: enabled }));
    if (enabled) {
      return;
    }

    onUpdate((current) => {
      const nextRoleOverrides = { ...current.roleOverrides };

      for (const role of Object.keys(current.roleOverrides)) {
        const draftRoleOverride = { ...nextRoleOverrides[role] };
        delete draftRoleOverride[field];

        const nextRoleOverride = removeUndefinedFields(draftRoleOverride);
        if (Object.keys(nextRoleOverride).length === 0) {
          delete nextRoleOverrides[role];
        } else {
          nextRoleOverrides[role] = nextRoleOverride;
        }
      }

      return { ...current, roleOverrides: nextRoleOverrides };
    });
  };

  return (
    <div className="grid gap-5">
      {requiresDangerAcknowledgement ? (
        <CodexDangerAcknowledgement
          checked={isDangerAcknowledged}
          disabled={disabled}
          onCheckedChange={onDangerAcknowledgedChange}
        />
      ) : null}

      {FEATURE_FIELDS.map((field) => (
        <CodexFeatureGroup
          key={field}
          field={field}
          config={config}
          disabled={disabled}
          roleOverridesVisible={
            openRoleOverrideFields[field] === true || hasRoleOverrideForField(config, field)
          }
          onDefaultChange={updateDefault}
          onOverrideChange={updateOverride}
          onRoleOverridesEnabledChange={updateRoleOverridesEnabled}
        />
      ))}
    </div>
  );
}

function CodexDangerAcknowledgement({
  checked,
  disabled,
  onCheckedChange,
}: {
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-warning-border bg-warning-surface p-4 text-warning-surface-foreground">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">Confirm reduced Codex protections</p>
        <p className="max-w-3xl text-sm leading-6 text-pretty">
          Danger full access removes sandbox boundaries. The Never approval prompt option lets Codex
          proceed without asking. Confirm this only for trusted repositories and tasks.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Switch
          id="codex-danger-acknowledgement"
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
        <Label htmlFor="codex-danger-acknowledgement" className="text-sm font-medium">
          I understand these Codex settings reduce safety protections.
        </Label>
      </div>
    </div>
  );
}

function CodexFeatureGroup<Field extends CodexPolicyField>({
  field,
  config,
  disabled,
  roleOverridesVisible,
  onDefaultChange,
  onOverrideChange,
  onRoleOverridesEnabledChange,
}: {
  field: Field;
  config: CodexRuntimeConfig;
  disabled: boolean;
  roleOverridesVisible: boolean;
  onDefaultChange: <ChangeField extends CodexPolicyField>(
    field: ChangeField,
    value: CodexPolicyFields[ChangeField],
  ) => void;
  onOverrideChange: <ChangeField extends CodexPolicyField>(
    role: AgentRole,
    field: ChangeField,
    value: CodexPolicyFields[ChangeField] | undefined,
  ) => void;
  onRoleOverridesEnabledChange: <ChangeField extends CodexPolicyField>(
    field: ChangeField,
    enabled: boolean,
  ) => void;
}): ReactElement {
  const defaultValue = config.defaults[field];
  const defaultLabelId = `codex-${field}-default-label`;
  const roleOverrideSwitchId = `codex-${field}-role-overrides`;

  return (
    <RuntimePolicyCard title={POLICY_LABELS[field]}>
      <PolicyInfoPanel field={field} />

      <RuntimePolicyDefault
        labelId={defaultLabelId}
        label={`Default ${POLICY_LABELS[field].toLowerCase()}`}
      >
        <PolicyValueDropdown
          value={defaultValue}
          values={defaultValuesForField(field)}
          disabled={disabled}
          labelId={defaultLabelId}
          onChange={(value) => onDefaultChange(field, value)}
        />
      </RuntimePolicyDefault>

      <EffectivePolicyNotes config={config} field={field} />

      <RuntimePolicyRoleOverrides
        id={roleOverrideSwitchId}
        label={POLICY_LABELS[field]}
        enabled={roleOverridesVisible}
        disabled={disabled}
        onEnabledChange={(enabled) => onRoleOverridesEnabledChange(field, enabled)}
      >
        {roleOverridesVisible ? (
          <RoleOverrideRows
            field={field}
            config={config}
            disabled={disabled}
            onOverrideChange={onOverrideChange}
          />
        ) : null}
      </RuntimePolicyRoleOverrides>
    </RuntimePolicyCard>
  );
}

function PolicyInfoPanel<Field extends CodexPolicyField>({
  field,
}: {
  field: Field;
}): ReactElement {
  const values = defaultValuesForField(field);
  return (
    <RuntimePolicyInfo>
      <p className="max-w-3xl text-sm leading-6 text-pretty">{FEATURE_HELP[field]}</p>
      <dl className="grid gap-1.5 border-info-border/70 border-t pt-2 text-sm">
        {values.map((option) => {
          const display = policyValueDisplay(option);
          return (
            <div
              key={String(option)}
              className="grid gap-1 @min-[34rem]:grid-cols-[10rem_minmax(0,1fr)]"
            >
              <dt className="font-semibold">{display.label}</dt>
              <dd className="leading-relaxed text-foreground/80">{display.description}</dd>
            </div>
          );
        })}
      </dl>
    </RuntimePolicyInfo>
  );
}

function RoleOverrideRows<Field extends CodexPolicyField>({
  field,
  config,
  disabled,
  onOverrideChange,
}: {
  field: Field;
  config: CodexRuntimeConfig;
  disabled: boolean;
  onOverrideChange: <ChangeField extends CodexPolicyField>(
    role: AgentRole,
    field: ChangeField,
    value: CodexPolicyFields[ChangeField] | undefined,
  ) => void;
}): ReactElement {
  const workflows = useWorkflowSettings();
  if (!workflows.data || workflows.error)
    return (
      <p role={workflows.error ? "alert" : "status"}>
        {workflows.error?.message ?? "Loading workflow roles..."}
      </p>
    );
  return (
    <div className="divide-y divide-border rounded-md border border-border">
      {workflows.data.roles.map(({ role, label, definition }) => {
        const roleLabelId = `codex-${field}-${role}-override-label`;
        const roleOverride = config.roleOverrides[role];

        return (
          <div
            key={role}
            className="grid gap-2 px-3 py-2.5 @min-[28rem]:grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)] @min-[28rem]:items-center"
          >
            <Label id={roleLabelId} className="text-sm font-medium text-foreground">
              {label}
            </Label>
            <RoleOverrideDropdown
              field={field}
              role={definition}
              roleOverride={roleOverride}
              disabled={disabled}
              labelId={roleLabelId}
              onChange={(value) => onOverrideChange(role, field, value)}
            />
          </div>
        );
      })}
    </div>
  );
}

function RoleOverrideDropdown<Field extends CodexPolicyField>({
  field,
  role,
  roleOverride,
  disabled,
  labelId,
  onChange,
}: {
  field: Field;
  role: AgentRoleDefinition;
  roleOverride: CodexRoleOverride | undefined;
  disabled: boolean;
  labelId: string;
  onChange: (value: CodexPolicyFields[Field] | undefined) => void;
}): ReactElement {
  const value = roleOverride?.[field];
  const values = valuesForRole(field, role);
  const options = [
    {
      value: INHERIT_ROLE_OVERRIDE_VALUE,
      label: "Inherited",
      description: "Use the default value for this role.",
    },
    ...values.map((option) => {
      const display = policyValueDisplay(option);
      return {
        value: String(option),
        label: display.label,
        description: display.description,
      };
    }),
  ];

  return (
    <Combobox
      value={value === undefined ? INHERIT_ROLE_OVERRIDE_VALUE : String(value)}
      options={options}
      disabled={disabled}
      triggerAriaLabelledBy={labelId}
      searchPlaceholder="Search options…"
      emptyText="No option found."
      triggerClassName="h-10"
      wrapOptionLabels
      onValueChange={(nextValue) => {
        if (nextValue === INHERIT_ROLE_OVERRIDE_VALUE) {
          onChange(undefined);
          return;
        }
        onChange(policyValueFromOption(values, nextValue));
      }}
    />
  );
}

function valuesForRole<Field extends CodexPolicyField>(
  field: Field,
  role: Pick<AgentRoleDefinition, "workspaceAccess">,
): readonly CodexPolicyFields[Field][] {
  const values = defaultValuesForField(field);
  if (field === "sandboxMode") {
    return values.filter((value) => role.workspaceAccess === "read" || value !== "read-only");
  }
  return values;
}

const effectivePolicyNotes = (
  config: CodexRuntimeConfig,
  field: CodexPolicyField,
  roles: WorkflowSettingsData["roles"],
) => {
  const notes: string[] = [];
  const errors: string[] = [];
  let reviewerIsInactive = false;

  for (const { role, label, definition } of roles) {
    try {
      const effective = resolveCodexEffectivePolicy(
        config,
        role,
        definition.workspaceAccess === "write",
      );
      const effectiveValue = effective[field] ?? false;

      if (field === "sandboxMode" && effective.adjustmentReason) {
        notes.push(
          `Effective for ${label}: ${policyValueDisplay(effectiveValue).label}. ${effective.adjustmentReason}`,
        );
      }
      if (field === "approvalsReviewer" && !effective.approvalsReviewerApplies) {
        reviewerIsInactive = true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${label}: ${message}`);
    }
  }

  if (reviewerIsInactive) {
    notes.push("Reviewer is saved but has no effect while approval prompts are never.");
  }

  return { notes, errors };
};

function EffectivePolicyNotes({
  config,
  field,
}: {
  config: CodexRuntimeConfig;
  field: CodexPolicyField;
}): ReactElement | null {
  const workflows = useWorkflowSettings();
  const { notes, errors } = effectivePolicyNotes(config, field, workflows.data?.roles ?? []);

  if (notes.length === 0 && errors.length === 0) {
    return null;
  }

  return (
    <div className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {errors.map((error) => (
        <p key={error} className="text-destructive">
          {error}
        </p>
      ))}
    </div>
  );
}

export function AgentRuntimesSection({
  agentRuntimes,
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
  const lastFocusedRuntimeKind = useRef<RuntimeKind | null>(null);
  const requestedRuntimeKind = focusRequest?.runtimeKind ?? null;
  const effectiveSelectedRuntimeKind =
    requestedRuntimeKind ?? (selectedRuntimeKind || lastFocusedRuntimeKind.current);
  const executableQueryError = executableValidation.error
    ? errorMessage(executableValidation.error)
    : null;
  const selectedDefinition =
    sortedRuntimeDefinitions.find(
      (definition) => definition.kind === effectiveSelectedRuntimeKind,
    ) ?? sortedRuntimeDefinitions[0];

  return (
    <div className="@container/runtime-settings grid gap-4 p-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Agent runtimes</h3>
        <p className="text-xs text-muted-foreground">
          Disabled runtimes are not started automatically and must be enabled before new agent
          sessions can use them.
        </p>
      </div>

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
            disabled={disabled || executableValidation.checkingRuntimeKinds.length > 0}
            onClick={() => void executableValidation.refetch()}
          >
            Retry executable check
          </Button>
        </div>
      ) : null}

      {selectedDefinition ? (
        <div className="grid gap-4 overflow-hidden rounded-md border border-border bg-card @min-[48rem]/runtime-settings:grid-cols-[15rem_minmax(0,1fr)]">
          <aside
            aria-label="Agent runtimes"
            className="border-b border-border bg-pane/50 p-3 @min-[48rem]/runtime-settings:border-r @min-[48rem]/runtime-settings:border-b-0"
          >
            <div
              className="grid gap-1 @min-[32rem]/runtime-settings:grid-cols-3 @min-[48rem]/runtime-settings:grid-cols-1"
              role="tablist"
            >
              {sortedRuntimeDefinitions.map((definition) => {
                const runtimeKind = definition.kind;
                const enabled = agentRuntimes[runtimeKind]?.enabled === true;
                const tabId = `agent-runtime-tab-${definition.kind}`;
                const panelId = `agent-runtime-panel-${definition.kind}`;
                return (
                  <Button
                    key={definition.kind}
                    id={tabId}
                    type="button"
                    role="tab"
                    aria-controls={panelId}
                    aria-selected={selectedDefinition.kind === definition.kind}
                    variant="ghost"
                    className={cn(
                      "w-full justify-between gap-2 border px-3 text-left",
                      selectedDefinition.kind === definition.kind
                        ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground dark:border-transparent dark:bg-selected-surface dark:text-foreground dark:hover:bg-selected-surface dark:hover:text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-background hover:text-foreground",
                    )}
                    disabled={disabled}
                    onClick={() => {
                      lastFocusedRuntimeKind.current = null;
                      setSelectedRuntimeKind(definition.kind);
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        data-runtime-logo={runtimeKind}
                        className="flex size-5 shrink-0 items-center justify-center"
                      >
                        <AgentRuntimeIcon runtimeKind={runtimeKind} />
                      </span>
                      <span className="truncate">{definition.label}</span>
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0 border",
                        enabled
                          ? "border-green-200 bg-green-50 text-green-700 dark:border-success-border dark:bg-success-surface dark:text-green-300"
                          : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </Button>
                );
              })}
            </div>
          </aside>

          {(() => {
            return (
              <div
                id={`agent-runtime-panel-${selectedDefinition.kind}`}
                role="tabpanel"
                aria-labelledby={`agent-runtime-tab-${selectedDefinition.kind}`}
                className="min-w-0 space-y-4 p-3"
              >
                <RuntimeExecutablePanel
                  runtimes={agentRuntimes}
                  definitions={[selectedDefinition]}
                  results={executableValidation.results}
                  disabled={disabled}
                  isChecking={isCheckingExecutables}
                  checkingRuntimeKinds={executableValidation.checkingRuntimeKinds}
                  checkAgainPlacement="runtime-status"
                  focusRuntimeKind={requestedRuntimeKind}
                  onFocusRuntimeHandled={(runtimeKind) => {
                    lastFocusedRuntimeKind.current = runtimeKind;
                    if (focusRequest?.runtimeKind === runtimeKind) {
                      onFocusRequestHandled?.(focusRequest);
                    }
                  }}
                  onChange={(next) => onUpdateAgentRuntimes(() => next)}
                  onCheckAgain={() => void onCheckAgain()}
                />
                {selectedDefinition.kind === "opencode" ? (
                  <OpenCodePermissionsSettings
                    config={agentRuntimes.opencode}
                    disabled={disabled}
                    onUpdate={(updater) =>
                      onUpdateAgentRuntimes((current) => ({
                        ...current,
                        opencode: updater(current.opencode),
                      }))
                    }
                  />
                ) : null}
                {selectedDefinition.kind === "codex" ? (
                  <CodexSettings
                    config={codexConfigWithDefaults(agentRuntimes.codex)}
                    disabled={disabled}
                    requiresDangerAcknowledgement={requiresCodexDangerAcknowledgement}
                    isDangerAcknowledged={isCodexDangerAcknowledged}
                    onDangerAcknowledgedChange={onCodexDangerAcknowledgedChange}
                    onUpdate={(updater) =>
                      onUpdateAgentRuntimes((current) => ({
                        ...current,
                        codex: updater(codexConfigWithDefaults(current.codex)),
                      }))
                    }
                  />
                ) : null}
                {selectedDefinition.kind === "antigravity" ? (
                  <AntigravityPolicySettings
                    config={agentRuntimes.antigravity}
                    disabled={disabled}
                    onUpdate={(updater) =>
                      onUpdateAgentRuntimes((current) => ({
                        ...current,
                        antigravity: updater(current.antigravity),
                      }))
                    }
                  />
                ) : null}
                {selectedDefinition.kind === "claude" ? (
                  <>
                    <ClaudePolicySection
                      config={agentRuntimes.claude}
                      disabled={disabled}
                      requiresAcknowledgement={requiresClaudeDangerAcknowledgement}
                      acknowledged={isClaudeDangerAcknowledged}
                      onAcknowledgedChange={onClaudeDangerAcknowledgedChange}
                      onChange={(claude) =>
                        onUpdateAgentRuntimes((current) => ({ ...current, claude }))
                      }
                    />
                  </>
                ) : null}
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="rounded-md border border-border bg-card p-3 text-sm text-muted-foreground">
          No runtimes are available.
        </div>
      )}
    </div>
  );
}

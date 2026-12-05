import type {
  AgentRoleDefinition,
  CodexPolicyFields,
  CodexRoleOverride,
  CodexRuntimeConfig,
} from "@openducktor/contracts";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { type ReactElement, useState } from "react";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  type CodexPolicyField,
  defaultValuesForField,
  effectivePolicyNotes,
  FEATURE_FIELDS,
  FEATURE_HELP,
  hasRoleOverrideForField,
  INHERIT_ROLE_OVERRIDE_VALUE,
  POLICY_LABELS,
  policyValueDisplay,
  policyValueFromOption,
  removeUndefinedFields,
  valuesForRole,
} from "./settings-codex-policy-fields";
import {
  RuntimePolicyCard,
  RuntimePolicyDefault,
  RuntimePolicyInfo,
  RuntimePolicyRoleOverrides,
} from "./settings-runtime-policy-layout";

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

export function CodexSettings({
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

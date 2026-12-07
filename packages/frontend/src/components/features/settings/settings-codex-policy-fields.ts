import {
  CODEX_APPROVAL_POLICY_VALUES,
  CODEX_APPROVALS_REVIEWER_VALUES,
  CODEX_SANDBOX_MODE_VALUES,
  DEFAULT_CODEX_RUNTIME_POLICY,
  resolveCodexEffectivePolicy,
  type AgentRoleDefinition,
  type CodexPolicyFields,
  type CodexRoleOverride,
  type CodexRuntimeConfig,
} from "@openducktor/contracts";
import type { WorkflowSettingsData } from "@openducktor/frontend-core/queries/workflow-settings";

export type CodexPolicyField = keyof CodexPolicyFields;

type CodexPolicyValuesByField = {
  readonly [Field in CodexPolicyField]: readonly CodexPolicyFields[Field][];
};

export type PolicyValueDisplay = {
  label: string;
  description: string;
};

export const POLICY_LABELS = {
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

export const FEATURE_HELP = {
  sandboxMode:
    "Choose the filesystem sandbox Codex starts with. Use danger-full-access only when this repository and task are trusted.",
  approvalPolicy:
    "Choose when Codex asks before proceeding. Never removes approval prompts and requires acknowledgement before saving.",
  approvalsReviewer:
    "Choose who reviews approval prompts. This setting is ignored while approval policy is never.",
  commandNetworkAccess:
    "Allow commands launched by Codex inside sandboxed turns to use the network. Danger full access is unrestricted.",
} satisfies Record<CodexPolicyField, string>;

export const FEATURE_FIELDS: CodexPolicyField[] = [
  "sandboxMode",
  "approvalPolicy",
  "approvalsReviewer",
  "commandNetworkAccess",
];

export const INHERIT_ROLE_OVERRIDE_VALUE = "__inherit__";

const CODEX_POLICY_VALUES_BY_FIELD: CodexPolicyValuesByField = {
  sandboxMode: CODEX_SANDBOX_MODE_VALUES,
  approvalPolicy: CODEX_APPROVAL_POLICY_VALUES,
  approvalsReviewer: CODEX_APPROVALS_REVIEWER_VALUES,
  commandNetworkAccess: [false, true],
};

export const defaultValuesForField = <Field extends CodexPolicyField>(
  field: Field,
): readonly CodexPolicyFields[Field][] => CODEX_POLICY_VALUES_BY_FIELD[field];

export const codexConfigWithDefaults = (config: CodexRuntimeConfig): CodexRuntimeConfig => ({
  enabled: config.enabled,
  executablePath: config.executablePath,
  defaults: { ...DEFAULT_CODEX_RUNTIME_POLICY, ...config.defaults },
  roleOverrides: config.roleOverrides ?? {},
});

export const removeUndefinedFields = (override: CodexRoleOverride): Partial<CodexPolicyFields> => {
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

export const policyValueDisplay = (value: string | boolean): PolicyValueDisplay => {
  const key = String(value);
  const label = VALUE_LABELS.get(key);
  const description = VALUE_HELP.get(key);
  if (!label || !description) {
    throw new Error(`Unknown Codex policy value: ${key}`);
  }
  return { label, description };
};

export const policyValueFromOption = <T extends string | boolean>(
  values: readonly T[],
  nextValue: string,
): T => {
  const selectedValue = values.find((value) => String(value) === nextValue);
  if (selectedValue === undefined) {
    throw new Error(`Unknown Codex policy value: ${nextValue}`);
  }
  return selectedValue;
};

export const hasRoleOverrideForField = (
  config: CodexRuntimeConfig,
  field: CodexPolicyField,
): boolean =>
  Object.values(config.roleOverrides).some((override) => override?.[field] !== undefined);

export function valuesForRole<Field extends CodexPolicyField>(
  field: Field,
  role: Pick<AgentRoleDefinition, "workspaceAccess">,
): readonly CodexPolicyFields[Field][] {
  const values = defaultValuesForField(field);
  if (field === "sandboxMode") {
    return values.filter((value) => role.workspaceAccess === "read" || value !== "read-only");
  }
  return values;
}

export const effectivePolicyNotes = (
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

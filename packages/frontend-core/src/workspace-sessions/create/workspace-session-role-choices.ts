import type { CustomAgentRole } from "@openducktor/contracts";
import { BUILTIN_WORKSPACE_SESSION_ROLES } from "@openducktor/workflows";

/** The role choice that creates a chat without a role. */
export const NO_CUSTOM_AGENT_ROLE = "none";

/** The label beside a built-in role in a role picker. */
export const BUILTIN_ROLE_LABEL = "Built-in";

export type DraftRoleChoice = {
  value: string;
  label: string;
  description?: string;
  /** A short tag beside the label, such as `Built-in`. */
  secondaryLabel?: string;
  /** Marks a role that OpenDucktor supplies. Settings cannot change it. */
  isBuiltin?: true;
  disabled?: boolean;
};

export type WorkspaceSessionRoleChoiceOptions = {
  /** True when the host can run built-in roles, as the `workflows.designer.v1` capability tells. */
  includeBuiltinRoles: boolean;
};

/** The role read of a draft: the user custom roles, and whether the read still runs. */
type RoleRead = { data: readonly CustomAgentRole[] | undefined; isPending: boolean };

/** The built-in roles that the host can run. */
const availableBuiltinRoles = ({ includeBuiltinRoles }: WorkspaceSessionRoleChoiceOptions) =>
  includeBuiltinRoles ? BUILTIN_WORKSPACE_SESSION_ROLES : [];

/**
 * The role choices of a new Workspace Session: `No role`, the built-in roles, and the user
 * custom roles. A user role with the name of a built-in role stays a separate choice. A selected
 * role that is not available shows as a disabled choice.
 */
export const projectRoleChoices = (
  roles: RoleRead,
  selectedRoleId: string | null,
  options: WorkspaceSessionRoleChoiceOptions,
): DraftRoleChoice[] | undefined => {
  if (!roles.data) return undefined;
  const choices: DraftRoleChoice[] = [
    { value: NO_CUSTOM_AGENT_ROLE, label: "No role" },
    ...availableBuiltinRoles(options).map((role): DraftRoleChoice => ({
      value: role.id,
      label: role.name,
      description: role.description,
      secondaryLabel: BUILTIN_ROLE_LABEL,
      isBuiltin: true,
    })),
    ...roles.data.map((role) => ({ value: role.id, label: role.name })),
  ];
  if (
    selectedRoleId !== null &&
    !roles.isPending &&
    !choices.some((choice) => choice.value === selectedRoleId)
  ) {
    choices.push({
      value: selectedRoleId,
      label: "Unavailable role",
      description: "No longer exists",
      disabled: true,
    });
  }
  return choices;
};

/** The name of the selected role, or null without a role or for a role that is not available. */
export const selectedWorkspaceSessionRoleName = (
  roles: readonly CustomAgentRole[] | undefined,
  selectedRoleId: string | null,
  options: WorkspaceSessionRoleChoiceOptions,
): string | null => {
  if (selectedRoleId === null) return null;
  const builtin = availableBuiltinRoles(options).find((role) => role.id === selectedRoleId);
  if (builtin) return builtin.name;
  return roles?.find((role) => role.id === selectedRoleId)?.name ?? null;
};

/** True when the host can run the built-in role with this ID. */
export const isAvailableBuiltinRoleId = (
  roleId: string,
  options: WorkspaceSessionRoleChoiceOptions,
): boolean => availableBuiltinRoles(options).some((role) => role.id === roleId);

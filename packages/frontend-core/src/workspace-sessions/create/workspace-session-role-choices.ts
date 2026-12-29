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
  disabled?: boolean;
};

/**
 * The role choices of a new Workspace Session: `No role`, the built-in roles, and the user
 * custom roles. A user role with the name of a built-in role stays a separate choice. A selected
 * role that is not available shows as a disabled choice.
 */
export const projectRoleChoices = (
  roles: readonly CustomAgentRole[] | undefined,
  selectedRoleId: string | null,
): DraftRoleChoice[] | undefined => {
  if (!roles) return undefined;
  const choices: DraftRoleChoice[] = [
    { value: NO_CUSTOM_AGENT_ROLE, label: "No role" },
    ...BUILTIN_WORKSPACE_SESSION_ROLES.map((role): DraftRoleChoice => ({
      value: role.id,
      label: role.name,
      description: role.description,
      secondaryLabel: BUILTIN_ROLE_LABEL,
    })),
    ...roles.map((role) => ({ value: role.id, label: role.name })),
  ];
  if (selectedRoleId !== null && !choices.some((choice) => choice.value === selectedRoleId)) {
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
): string | null => {
  if (selectedRoleId === null) return null;
  const builtin = BUILTIN_WORKSPACE_SESSION_ROLES.find((role) => role.id === selectedRoleId);
  if (builtin) return builtin.name;
  return roles?.find((role) => role.id === selectedRoleId)?.name ?? null;
};

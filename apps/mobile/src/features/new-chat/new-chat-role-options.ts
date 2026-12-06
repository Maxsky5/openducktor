import type { DraftRoleChoice } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-role-choices";
import { workspaceSessionRoleKindLabel } from "@openducktor/frontend-core/workspace-sessions/workspace-session-role-label";
import type { OptionChoice } from "@/ui/option-picker-model";

/** The role picker rows. A built-in role starts its detail with its `Built-in` label. */
export const roleOptionChoices = (choices: readonly DraftRoleChoice[]): OptionChoice[] =>
  choices.map((choice) => ({
    value: choice.value,
    label: choice.label,
    detail:
      choice.secondaryLabel && choice.description
        ? `${choice.secondaryLabel} · ${choice.description}`
        : (choice.secondaryLabel ?? choice.description),
    disabled: choice.disabled,
  }));

/** The text of the role chip and what a screen reader hears for it. */
export type RoleChipText = { label: string; accessibilityLabel: string };

export const roleChipText = (
  selectedRoleName: string | null,
  customAgentRoleId: string | null,
): RoleChipText => {
  if (customAgentRoleId === null) return { label: "No role", accessibilityLabel: "Role: No role" };
  const label = selectedRoleName ?? "Missing role";
  const kind = workspaceSessionRoleKindLabel({ id: customAgentRoleId });
  return { label, accessibilityLabel: `${kind}: ${label}` };
};

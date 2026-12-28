import { describe, expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import {
  NO_CUSTOM_AGENT_ROLE,
  projectRoleChoices,
  selectedWorkspaceSessionRoleName,
} from "./workspace-session-role-choices";

const sameNameRole = { id: "role-1", name: "Workflow designer", systemPrompt: "Mine" };
const roleRead = () => ({ data: [{ ...sameNameRole }], isPending: false });

describe("projectRoleChoices", () => {
  test("lists the built-in role beside No role and keeps a user role with the same name", () => {
    const choices = projectRoleChoices(roleRead(), null);
    expect(choices).toEqual([
      { value: NO_CUSTOM_AGENT_ROLE, label: "No role" },
      {
        value: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
        label: "Workflow designer",
        description: expect.any(String),
        secondaryLabel: "Built-in",
        isBuiltin: true,
      },
      { value: "role-1", label: "Workflow designer" },
    ]);
  });

  test("shows a selected role that no longer exists as a disabled choice", () => {
    const choices = projectRoleChoices(roleRead(), "role-deleted");
    expect(choices?.map((choice) => choice.value)).toEqual([
      NO_CUSTOM_AGENT_ROLE,
      BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      "role-1",
      "role-deleted",
    ]);
    expect(choices?.at(-1)).toMatchObject({ label: "Unavailable role", disabled: true });
  });

  test("waits for the user roles", () => {
    expect(projectRoleChoices({ data: undefined, isPending: true }, null)).toBeUndefined();
  });
});

describe("selectedWorkspaceSessionRoleName", () => {
  test("names the built-in role and user roles by ID", () => {
    const roles = [{ ...sameNameRole, name: "Reviewer" }];
    expect(selectedWorkspaceSessionRoleName(roles, BUILTIN_WORKFLOW_DESIGNER_ROLE_ID)).toBe(
      "Workflow designer",
    );
    expect(selectedWorkspaceSessionRoleName(roles, "role-1")).toBe("Reviewer");
    expect(selectedWorkspaceSessionRoleName(roles, null)).toBeNull();
  });
});

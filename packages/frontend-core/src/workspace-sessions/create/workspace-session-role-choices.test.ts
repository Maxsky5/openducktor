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
    const choices = projectRoleChoices(roleRead(), null, { includeBuiltinRoles: true });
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

  test("leaves out built-in roles for a host that cannot run them", () => {
    const choices = projectRoleChoices(roleRead(), BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, {
      includeBuiltinRoles: false,
    });
    expect(choices?.map((choice) => choice.value)).toEqual([
      NO_CUSTOM_AGENT_ROLE,
      "role-1",
      BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
    ]);
    expect(choices?.at(-1)).toMatchObject({ label: "Unavailable role", disabled: true });
  });

  test("waits for the user roles", () => {
    expect(
      projectRoleChoices({ data: undefined, isPending: true }, null, { includeBuiltinRoles: true }),
    ).toBeUndefined();
  });
});

describe("selectedWorkspaceSessionRoleName", () => {
  test("names the built-in role and user roles by ID", () => {
    const roles = [{ ...sameNameRole, name: "Reviewer" }];
    expect(
      selectedWorkspaceSessionRoleName(roles, BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, {
        includeBuiltinRoles: true,
      }),
    ).toBe("Workflow designer");
    expect(
      selectedWorkspaceSessionRoleName(roles, BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, {
        includeBuiltinRoles: false,
      }),
    ).toBeNull();
    expect(selectedWorkspaceSessionRoleName(roles, "role-1", { includeBuiltinRoles: true })).toBe(
      "Reviewer",
    );
    expect(selectedWorkspaceSessionRoleName(roles, null, { includeBuiltinRoles: true })).toBeNull();
  });
});

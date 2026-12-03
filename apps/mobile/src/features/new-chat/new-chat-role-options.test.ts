import { describe, expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import { roleChipText, roleOptionChoices } from "./new-chat-role-options";

describe("roleOptionChoices", () => {
  test("joins the tag and the description of a role into its detail", () => {
    const rows = roleOptionChoices([
      {
        value: "builtin",
        label: "Designer",
        secondaryLabel: "Built-in",
        description: "Edits workflows",
      },
      { value: "tagged", label: "Tagged", secondaryLabel: "Built-in" },
      { value: "described", label: "Described", description: "Reviews code" },
      { value: "plain", label: "Plain", disabled: true },
    ]);

    expect(rows.map((row) => [row.value, row.detail, row.disabled])).toEqual([
      ["builtin", "Built-in · Edits workflows", undefined],
      ["tagged", "Built-in", undefined],
      ["described", "Reviews code", undefined],
      ["plain", undefined, true],
    ]);
  });
});

describe("roleChipText", () => {
  test.each([
    [null, null, "No role", "Role: No role"],
    [
      "Workflow designer",
      BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      "Workflow designer",
      "Built-in role: Workflow designer",
    ],
    ["Reviewer", "role-1", "Reviewer", "Custom role: Reviewer"],
    [null, "removed-role", "Missing role", "Custom role: Missing role"],
  ] as const)("names role %s for the chip and a screen reader", (name, id, label, spoken) => {
    expect(roleChipText(name, id)).toEqual({ label, accessibilityLabel: spoken });
  });
});

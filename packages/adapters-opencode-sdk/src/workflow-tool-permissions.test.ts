import { describe, expect, test } from "bun:test";
import {
  ODT_BROWSER_TOOL_NAMES,
  ODT_MCP_TOOL_NAMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  toOpencodeExposedOdtToolIds,
} from "@openducktor/contracts";
import {
  buildRepositoryScopedPermissionRules,
  buildRoleScopedPermissionRules,
} from "./workflow-tool-permissions";
import { BUILTIN_ROLE_IDS } from "@openducktor/workflows/test-support";
import { testWorkflowRolePolicy } from "./opencode-v2.test-support";

const rolePolicy = (role: string) => testWorkflowRolePolicy({ workspaceId: "repo", role });

type PermissionRule = ReturnType<typeof buildRoleScopedPermissionRules>[number];

const findFinalExactAction = (rules: PermissionRule[], permission: string): string | null => {
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index];
    if (!rule) {
      continue;
    }
    if (rule.permission === permission) {
      return rule.action;
    }
  }

  return null;
};

describe("workflow-tool-permissions", () => {
  test("allows the complete trusted ODT catalog for repository scope without approval", () => {
    const rules = buildRepositoryScopedPermissionRules(OPENCODE_RUNTIME_DESCRIPTOR);

    expect(rules).toContainEqual({ permission: "openducktor_*", pattern: "*", action: "deny" });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_*",
      pattern: "*",
      action: "deny",
    });
    expect(rules.some((rule) => rule.permission === "task")).toBe(false);
    expect(rules).not.toContainEqual({ permission: "edit", pattern: "*", action: "deny" });
    for (const toolName of ODT_MCP_TOOL_NAMES) {
      for (const permission of toOpencodeExposedOdtToolIds(toolName)) {
        expect(findFinalExactAction(rules, permission)).toBe("allow");
      }
    }
    expect(findFinalExactAction(rules, "odt_create_task")).toBe("allow");
    expect(findFinalExactAction(rules, "odt_search_tasks")).toBe("allow");
  });

  test("allows runtime-provided repository ODT aliases without approval", () => {
    const rules = buildRepositoryScopedPermissionRules({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      workflowToolAliasesByCanonical: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
        odt_set_task_artifact: ["runtime_artifact_alias"],
      },
    });

    expect(findFinalExactAction(rules, "runtime_artifact_alias")).toBe("allow");
  });

  test("keeps approval prompts out of every workflow role policy", () => {
    for (const role of BUILTIN_ROLE_IDS) {
      const rules = buildRoleScopedPermissionRules({
        rolePolicy: rolePolicy(role),
        runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      });

      expect(rules.filter((rule) => rule.action === "ask")).toEqual([]);
    }
  });

  test("allows every browser tool, with its aliases, for every role and repository scope", () => {
    const scopes = [
      ...BUILTIN_ROLE_IDS.map((role) =>
        buildRoleScopedPermissionRules({
          rolePolicy: rolePolicy(role),
          runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
        }),
      ),
      buildRepositoryScopedPermissionRules(OPENCODE_RUNTIME_DESCRIPTOR),
    ];
    for (const rules of scopes) {
      for (const toolName of ODT_BROWSER_TOOL_NAMES) {
        for (const permission of toOpencodeExposedOdtToolIds(toolName)) {
          expect(findFinalExactAction(rules, permission)).toBe("allow");
        }
      }
    }
  });

  test("allows task search and create, with their aliases, for every workflow role", () => {
    for (const role of BUILTIN_ROLE_IDS) {
      const rules = buildRoleScopedPermissionRules({
        rolePolicy: rolePolicy(role),
        runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      });

      for (const permission of [
        "odt_search_tasks",
        "odt_create_task",
        "openducktor_odt_search_tasks",
        "functions.openducktor_odt_search_tasks",
        "openducktor_odt_create_task",
        "functions.openducktor_odt_create_task",
      ]) {
        expect(findFinalExactAction(rules, permission)).toBe("allow");
      }
      expect(findFinalExactAction(rules, "odt_list_workspaces")).toBe("allow");
    }
  });

  test("builds runtime-provided read-only permission rules plus allow-specific odt permissions for spec role", () => {
    const rules = buildRoleScopedPermissionRules({
      rolePolicy: rolePolicy("spec"),
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    });

    const deniedNativeTools = [
      "edit",
      "write",
      "apply_patch",
      "ast_grep_replace",
      "lsp_rename",
    ] as const;
    for (const toolName of deniedNativeTools) {
      expect(rules).toContainEqual({
        permission: toolName,
        pattern: "*",
        action: "deny",
      });
    }
    expect(rules.some((rule) => rule.permission === "task")).toBe(false);
    expect(rules).not.toContainEqual({ permission: "subagent", pattern: "*", action: "deny" });
    expect(rules).not.toContainEqual({ permission: "bash", pattern: "*", action: "deny" });
    expect(rules).toContainEqual({ permission: "openducktor_*", pattern: "*", action: "deny" });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_*",
      pattern: "*",
      action: "deny",
    });
    expect(rules).toContainEqual({
      permission: "odt_list_workspaces",
      pattern: "*",
      action: "deny",
    });
    expect(rules).toContainEqual({
      permission: "openducktor_odt_list_workspaces",
      pattern: "*",
      action: "deny",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_list_workspaces",
      pattern: "*",
      action: "deny",
    });
    expect(rules).toContainEqual({ permission: "odt_read_task", pattern: "*", action: "allow" });
    expect(rules).toContainEqual({
      permission: "odt_read_task_artifacts",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "odt_set_task_artifact",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "odt_apply_workflow_event",
      pattern: "*",
      action: "deny",
    });
    expect(findFinalExactAction(rules, "functions.openducktor_odt_set_task_artifact")).toBe(
      "allow",
    );
    expect(findFinalExactAction(rules, "functions.openducktor_odt_apply_workflow_event")).toBe(
      "deny",
    );
    expect(rules).toContainEqual({
      permission: "openducktor_odt_read_task",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "openducktor_odt_read_task_artifacts",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_read_task",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_read_task_artifacts",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "openducktor_odt_set_task_artifact",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_set_task_artifact",
      pattern: "*",
      action: "allow",
    });
    expect(rules).not.toContainEqual({
      permission: "openducktor_odt_apply_workflow_event",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "openducktor_odt_apply_workflow_event",
      pattern: "*",
      action: "deny",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_apply_workflow_event",
      pattern: "*",
      action: "deny",
    });
  });

  test("does not inject read-only native tool denies for build role", () => {
    const rules = buildRoleScopedPermissionRules({
      rolePolicy: rolePolicy("build"),
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    });

    expect(rules).not.toContainEqual({ permission: "edit", pattern: "*", action: "deny" });
    expect(rules).not.toContainEqual({ permission: "write", pattern: "*", action: "deny" });
    expect(rules).not.toContainEqual({ permission: "apply_patch", pattern: "*", action: "deny" });
    expect(rules).toContainEqual({
      permission: "odt_apply_workflow_event",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "openducktor_odt_apply_workflow_event",
      pattern: "*",
      action: "allow",
    });
    expect(rules).toContainEqual({
      permission: "functions.openducktor_odt_apply_workflow_event",
      pattern: "*",
      action: "allow",
    });
    expect(findFinalExactAction(rules, "functions.openducktor_odt_apply_workflow_event")).toBe(
      "allow",
    );
    expect(findFinalExactAction(rules, "functions.openducktor_odt_set_task_artifact")).toBe(
      "allow",
    );
  });
});

// Independent last-match evaluation of the native wildcard contract.
const matches = (value: string, pattern: string): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(value);
const effectiveAction = (rules: PermissionRule[], permission: string): string =>
  rules.findLast((rule) => matches(permission, rule.permission) && matches("target", rule.pattern))
    ?.action ?? "ask";

test.each([
  ["spec", "odt_set_task_artifact"],
  ["planner", "odt_set_task_artifact"],
  ["build", "odt_apply_workflow_event"],
  ["qa", "odt_set_task_artifact"],
] as const)(
  "%s rules deny unknown tools despite native grants and keep eligible writes allowed",
  (role, eligible) => {
    const rules: PermissionRule[] = [
      { permission: "*", pattern: "*", action: "allow" },
      ...buildRoleScopedPermissionRules({
        rolePolicy: rolePolicy(role),
        runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      }),
    ];
    for (const prefix of ["", "openducktor_", "functions.openducktor_"]) {
      expect(effectiveAction(rules, `${prefix}odt_future_tool`)).toBe("deny");
      expect(effectiveAction(rules, `${prefix}odt_list_workspaces`)).toBe("allow");
      expect(effectiveAction(rules, `${prefix}${eligible}`)).toBe("allow");
    }
    expect(effectiveAction(rules, "other_mcp_tool")).toBe("allow");
    expect(effectiveAction(rules, "bash")).toBe("allow");
    expect(effectiveAction(rules, "task")).toBe("allow");
    expect(effectiveAction(rules, "subagent")).toBe("allow");
    expect(effectiveAction(rules, "shell")).toBe("allow");
    expect(effectiveAction(rules, "edit")).toBe(role === "build" ? "allow" : "deny");
    for (const prefix of ["", "openducktor_", "functions.openducktor_"]) {
      expect(effectiveAction(rules, `${prefix}odt_browser_click`)).toBe("allow");
    }
  },
);

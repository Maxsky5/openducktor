import { describe, expect, test } from "bun:test";
import { ODT_ROLE_TOOL_NAMES } from "@openducktor/contracts";
import { roleWritesArtifact } from "../../task-workflow/task-rules";
import { BUILTIN_ROLES } from "../roles/roles";
import { specPlanBuildWorkflow } from "./workflow";

describe("agent orchestrator role policy contract", () => {
  test("matches the workflow tool catalog", () => {
    const grantedTools = new Set(BUILTIN_ROLES.flatMap((role) => role.tools));
    expect([...grantedTools].sort()).toEqual([...ODT_ROLE_TOOL_NAMES].sort());
  });

  test("limits which workflow artifacts each role can write", () => {
    const { roles, artifacts } = specPlanBuildWorkflow.definition;
    const codes = artifacts.map(({ id }) => id);
    const writable = (role: string) =>
      codes.filter((code) => roleWritesArtifact(specPlanBuildWorkflow, role, code));
    expect(Object.fromEntries(roles.map(({ id }) => [id, writable(id)]))).toEqual({
      spec: ["spec"],
      planner: ["plan"],
      build: ["spec", "plan"],
      qa: ["qaReport"],
    });
  });

  test("only Builder writes to the workspace and creates pull requests", () => {
    const rolesWith = (matches: (role: (typeof BUILTIN_ROLES)[number]) => boolean) =>
      BUILTIN_ROLES.filter(matches).map(({ id }) => id);
    expect(rolesWith(({ workspaceAccess }) => workspaceAccess === "write")).toEqual(["build"]);
    expect(rolesWith(({ tools }) => tools.includes("odt_set_pull_request"))).toEqual(["build"]);
  });

  test("lets every workflow role read task data", () => {
    for (const { tools } of BUILTIN_ROLES) {
      expect(tools).toContain("odt_read_task");
      expect(tools).toContain("odt_read_task_assets");
      expect(tools).toContain("odt_read_task_artifacts");
    }
  });

  test("lets every workflow role search and create tasks", () => {
    for (const { tools } of BUILTIN_ROLES) {
      expect(tools).toContain("odt_search_tasks");
      expect(tools).toContain("odt_create_task");
    }
  });

  test("lets every workflow role update task fields", () => {
    for (const { tools } of BUILTIN_ROLES) {
      expect(tools).toContain("odt_update_task");
    }
  });
});

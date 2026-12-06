import { describe, expect, test } from "bun:test";
import { BUILTIN_ROLES } from "@openducktor/workflows";
import type { RepositoryWorkflowFiles } from "@/components/features/settings/repository-sharing/repository-sharing-context";
import { repositoryRoleRows } from "./model-defaults-model";

const role = (id: string, authoredWorkflowId?: string) => ({
  role: id,
  label: id,
  definition: { ...BUILTIN_ROLES[0]!, id },
  ...(authoredWorkflowId && {
    origin: { kind: "repository" as const, workspaceId: "ws", authoredWorkflowId },
  }),
});

const roles = [role("build"), role("current:designer", "current"), role("gone:designer", "gone")];
const files = (shared: readonly string[] = []): RepositoryWorkflowFiles => ({
  has: (authoredWorkflowId) => authoredWorkflowId === "current",
  sets: (target) => "entry" in target && shared.includes(target.entry),
});
const rows = (...args: Parameters<typeof repositoryRoleRows>) =>
  repositoryRoleRows(...args).map(({ role: id, workflowGone }) => [id, workflowGone]);

describe("repositoryRoleRows", () => {
  test("shows host roles and the roles of the workflows that the checkout has", () => {
    expect(rows(roles, files(), {})).toEqual([
      ["build", false],
      ["current:designer", false],
    ]);
  });

  test("keeps a role of a workflow that left the checkout while it has a value, marked", () => {
    const local = {
      "gone:designer": {
        runtimeKind: "claude" as const,
        providerId: "p",
        modelId: "m",
        variant: "",
        profileId: "",
      },
    };
    expect(rows(roles, files(), local)).toContainEqual(["gone:designer", true]);
    expect(rows(roles, files(["gone:designer"]), {})).toContainEqual(["gone:designer", true]);
  });

  test("shows every role of the catalog before the files are known", () => {
    expect(rows(roles, null, {}).map(([id]) => id)).toEqual([
      "build",
      "current:designer",
      "gone:designer",
    ]);
  });
});

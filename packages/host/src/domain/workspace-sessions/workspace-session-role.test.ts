import { expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE } from "@openducktor/workflows";
import {
  repositoryScopeForSession,
  resolveWorkspaceSessionSystemPrompt,
} from "./workspace-session-role";

test("marks only a Workflow designer session scope with its built-in role", () => {
  expect(repositoryScopeForSession("repo", BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, "Chat")).toEqual({
    kind: "repository",
    workspaceId: "repo",
    title: "Chat",
    builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  });
  for (const roleSnapshotId of [null, undefined, "role-1", "builtin:other"])
    expect(repositoryScopeForSession("repo", roleSnapshotId)).toEqual({
      kind: "repository",
      workspaceId: "repo",
    });
});

test("runs the current built-in prompt and keeps a custom role prompt", () => {
  expect(
    resolveWorkspaceSessionSystemPrompt({
      id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      name: "Workflow designer",
      systemPrompt: "Older built-in instructions.",
    }),
  ).toBe(BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt);
  // A user custom role with the same name keeps its own prompt.
  expect(
    resolveWorkspaceSessionSystemPrompt({
      id: "role-1",
      name: "Workflow designer",
      systemPrompt: "Custom instructions.",
    }),
  ).toBe("Custom instructions.");
  expect(resolveWorkspaceSessionSystemPrompt(null)).toBe("");
});

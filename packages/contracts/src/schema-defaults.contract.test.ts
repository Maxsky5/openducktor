import { describe, expect, test } from "bun:test";
import * as contracts from "./index";

describe("contract schema defaults", () => {
  test("keeps odt_list_workspaces workspace-free and workspace-scoped tool inputs overrideable", () => {
    expect(contracts.ListWorkspacesInputSchema.parse({})).toEqual({});
    expect(contracts.ReadTaskInputSchema.parse({ workspaceId: "repo", taskId: "task-1" })).toEqual({
      workspaceId: "repo",
      taskId: "task-1",
    });
    expect(
      contracts.CreateTaskInputSchema.parse({
        workspaceId: "repo",
        title: "Bridge task",
        issueType: "task",
        priority: 2,
      }),
    ).toEqual({
      workspaceId: "repo",
      title: "Bridge task",
      issueType: "task",
      priority: 2,
    });
  });
});

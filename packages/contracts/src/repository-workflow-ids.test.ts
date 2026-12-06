import { describe, expect, test } from "bun:test";
import {
  parseRepositoryRoleId,
  parseRepositoryWorkflowId,
  repositoryRoleId,
  repositoryWorkflowId,
} from "./repository-workflow-ids";

describe("repository IDs", () => {
  test("parse the authored parts back, also with a colon in them", () => {
    expect(parseRepositoryWorkflowId(repositoryWorkflowId("ws", "bug:flow"))).toEqual({
      workspaceId: "ws",
      authoredWorkflowId: "bug:flow",
    });
    expect(parseRepositoryRoleId(repositoryRoleId("ws", "bug:flow", "tri%ager"))).toEqual({
      workspaceId: "ws",
      authoredWorkflowId: "bug:flow",
      authoredRoleId: "tri%ager",
    });
  });

  test("give null for another ID or a malformed one", () => {
    expect(parseRepositoryWorkflowId("custom-flow")).toBeNull();
    expect(parseRepositoryWorkflowId(repositoryRoleId("ws", "flow", "role"))).toBeNull();
    expect(parseRepositoryRoleId(repositoryWorkflowId("ws", "flow"))).toBeNull();
    expect(parseRepositoryRoleId("repository:ws:%E0%A4%A:role")).toBeNull();
  });
});

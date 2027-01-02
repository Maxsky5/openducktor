import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { buildWorkViewLinks } from "./work-view-links";

describe("buildWorkViewLinks", () => {
  test("lists the task work views", () => {
    const links = buildWorkViewLinks({ workspaceId: "ws", taskId: "task-1" });
    expect(links.map((link) => link.label)).toEqual([
      "Changes",
      "Files",
      "Artifacts",
      "CI Checks",
      "Terminals",
      "Browser",
    ]);
    expect(new Set(links.map((link) => link.icon)).size).toBe(links.length);
    expect(links[2]?.route).toEqual({
      pathname: "/work/artifacts",
      params: { workspaceId: "ws", taskId: "task-1" },
    });
  });

  test("lists the chat work views", () => {
    const owner = {
      workspaceId: "ws",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo",
    };
    const links = buildWorkViewLinks(owner);
    expect(links.map((link) => link.label)).toEqual(["Changes", "Files", "Terminals", "Browser"]);
    expect(links[0]?.route).toEqual({ pathname: "/work/changes", params: owner });
    const noProject = buildWorkViewLinks({ ...owner, workspaceId: NO_PROJECT_WORKSPACE_ID });
    expect(noProject.map((link) => link.label)).toEqual(["Files", "Terminals", "Browser"]);
  });

  test("lists nothing for a session without an owner", () => {
    expect(buildWorkViewLinks(null)).toEqual([]);
  });
});

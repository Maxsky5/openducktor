import { describe, expect, test } from "bun:test";
import { createRepoStaleGuard } from "./core";

describe("agent-orchestrator/support/core", () => {
  test("creates a stale-repo guard bound to initial repo epoch", () => {
    const repoEpochRef = { current: 3 };
    const currentWorkspaceIdRef = { current: "workspace-1" };
    const isStale = createRepoStaleGuard({
      workspaceId: "workspace-1",
      repoEpochRef,
      currentWorkspaceIdRef,
    });

    expect(isStale()).toBe(false);
    repoEpochRef.current = 4;
    expect(isStale()).toBe(true);
  });

  test("uses only the stable current workspace ID ref", () => {
    const repoEpochRef = { current: 1 };
    const currentWorkspaceIdRef = { current: "workspace-1" };
    const isStale = createRepoStaleGuard({
      workspaceId: "workspace-1",
      repoEpochRef,
      currentWorkspaceIdRef,
    });

    expect(isStale()).toBe(false);
    currentWorkspaceIdRef.current = "workspace-2";
    expect(isStale()).toBe(true);
  });
});

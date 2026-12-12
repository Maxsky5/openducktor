import { describe, expect, test } from "bun:test";
import { requireRepoRuntimeRef, requireSessionWorkingDirectory } from "./runtime-connections";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("runtime-connections", () => {
  test("requireRepoRuntimeRef trims and validates logical runtime identity", () => {
    expect(
      requireRepoRuntimeRef(
        {
          runnerId: ` ${RUNNER_ID} `,
          workspaceId: " workspace-1 ",
          runtimeKind: "opencode",
        },
        "list models",
      ),
    ).toEqual({
      runnerId: RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
    });
  });

  test("requireRepoRuntimeRef rejects a missing runner ID", () => {
    expect(() =>
      requireRepoRuntimeRef(
        { runnerId: " ", workspaceId: "workspace-1", runtimeKind: "opencode" },
        "list models",
      ),
    ).toThrow("Runner ID is required to list models.");
  });

  test("requireRepoRuntimeRef rejects a missing workspace ID", () => {
    expect(() =>
      requireRepoRuntimeRef(
        { runnerId: RUNNER_ID, workspaceId: " ", runtimeKind: "opencode" },
        "list models",
      ),
    ).toThrow("Workspace ID is required to list models.");
  });

  test("requireSessionWorkingDirectory trims and validates the session cwd", () => {
    expect(requireSessionWorkingDirectory(" /repo/worktree ", "load history")).toBe(
      "/repo/worktree",
    );
  });

  test("requireSessionWorkingDirectory rejects missing session cwd", () => {
    expect(() => requireSessionWorkingDirectory(" ", "load history")).toThrow(
      "Session workingDirectory is required to load history.",
    );
  });
});

import { describe, expect, test } from "bun:test";
import {
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import { chooseInitialSettingsWorkspaceId } from "./settings-workspace-selection";

// "repo-b" comes first, so the fallback proves the sort.
const workspaces = {
  "repo-b": createRepoSettingsConfigFixture("repo-b", "/repo-b"),
  "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a"),
};

describe("settings workspace selection", () => {
  test("selects initial repo using active workspace when available", () => {
    const snapshot = createSettingsSnapshotFixture({ workspaces });

    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "preferred", workspaceId: "repo-b" }),
    ).toBe("repo-b");
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "preferred", workspaceId: "missing" }),
    ).toBe("repo-a");
    expect(
      chooseInitialSettingsWorkspaceId(createSettingsSnapshotFixture({ workspaces: {} }), {
        kind: "preferred",
        workspaceId: null,
      }),
    ).toBeNull();
  });

  test("requires an exact workspace match for explicit settings navigation", () => {
    const snapshot = createSettingsSnapshotFixture({ workspaces });

    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: "repo-b" }),
    ).toBe("repo-b");
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: "missing" }),
    ).toBeNull();
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: null }),
    ).toBeNull();
  });
});

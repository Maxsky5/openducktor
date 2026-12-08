import { describe, expect, test } from "bun:test";
import {
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import { getSettingsSaveBlocker } from "./settings-modal-save-policy";
import { countCopyPathErrors } from "./settings-repository-copy-paths";

describe("copied path validation", () => {
  test("counts the shown field of the selected repository and the drafts of the others", () => {
    const snapshot = createSettingsSnapshotFixture({
      workspaces: {
        repo: { ...createRepoSettingsConfigFixture("repo", "/repo"), worktreeCopyPaths: [".env"] },
        other: {
          ...createRepoSettingsConfigFixture("other", "/other"),
          worktreeCopyPaths: ["/etc/passwd", ""],
        },
      },
    });
    // The selected repository shows its shared value, which the local draft does not hold.
    const shown = { ...snapshot.workspaces.repo!, worktreeCopyPaths: ["../evil", ".git/config"] };
    expect(countCopyPathErrors(snapshot, shown)).toBe(3);
    expect(countCopyPathErrors(snapshot, snapshot.workspaces.repo!)).toBe(1);
  });

  test("an invalid copied path blocks the save with its count", () => {
    const blocker = getSettingsSaveBlocker({
      openCodePermissions: [],
      gitProvider: {
        hasErrors: false,
        errorCount: 0,
        invalidWorkspaceIds: [],
        selectedWorkspaceId: "repo",
      },
      customAgentRoles: { hasErrors: false, errorCount: 0 },
      worktreeCopyPaths: { errorCount: 1 },
      prompt: { hasErrors: false, errorCount: 0 },
      reusablePrompts: { hasErrors: false, errorCount: 0 },
      runtimeRequest: { isPending: false, error: null },
      runtimeAvailability: { hasErrors: false, errorCount: 0, invalidKind: null },
      hasUnacknowledgedCodexDangerousSettings: false,
    });
    expect(blocker).toEqual({
      reason: "Fix 1 path in Files copied to worktrees before saving.",
      runtimeKind: null,
    });
  });
});

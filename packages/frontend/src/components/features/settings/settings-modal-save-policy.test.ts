import { describe, expect, test } from "bun:test";
import {
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  getSettingsSaveBlocker,
  hasAnyDirtySections,
  validateGitProviderDrafts,
} from "./settings-modal-save-policy";
import { createValidation } from "./settings-save-validation.test-support";
import { EMPTY_DIRTY_SECTIONS } from "./use-settings-modal-dirty-state";

describe("settings-modal-save-policy", () => {
  test("detects a dirty settings section", () => {
    expect(hasAnyDirtySections(EMPTY_DIRTY_SECTIONS)).toBe(false);
    const globalGitOnly = {
      ...EMPTY_DIRTY_SECTIONS,
      globalGit: true,
    };
    expect(hasAnyDirtySections(globalGitOnly)).toBe(true);
  });

  test("allows a disabled Azure provider without repository details", () => {
    const snapshot = createSettingsSnapshotFixture({
      workspaces: {
        repo: createRepoSettingsConfigFixture("repo", "/repo", {
          id: "azure_devops",
          enabled: false,
          autoDetected: false,
        }),
      },
    });

    expect(validateGitProviderDrafts(snapshot, "repo", 0)).toEqual({
      errorCount: 0,
      invalidWorkspaceIds: [],
    });
  });

  test.each([
    {
      openCodePermissions: [],
      reason: "Fix 2 prompt placeholder errors before saving.",
      runtimeKind: null,
    },
    {
      openCodePermissions: ["Defaults rule 2: Enter a pattern; use * to match all inputs."],
      reason:
        "Fix OpenCode permissions before saving. Defaults rule 2: Enter a pattern; use * to match all inputs.",
      runtimeKind: "opencode",
    },
  ])(
    "selects the first settings save blocker and its required UI action: %j",
    ({ openCodePermissions, reason, runtimeKind }) => {
      const blocker = getSettingsSaveBlocker(
        createValidation({
          openCodePermissions,
          prompt: { hasErrors: true, errorCount: 2 },
          reusablePrompts: { hasErrors: true, errorCount: 3 },
          runtimeRequest: { isPending: true, error: "request failed" },
          runtimeAvailability: { hasErrors: true, errorCount: 1, invalidKind: "claude" },
          hasUnacknowledgedCodexDangerousSettings: true,
        }),
      );

      expect(blocker).toEqual({
        reason,
        runtimeKind,
      });
    },
  );

  test("blocks save when Azure DevOps fields are invalid", () => {
    const blocker = getSettingsSaveBlocker(
      createValidation({
        gitProvider: {
          hasErrors: true,
          errorCount: 2,
          invalidWorkspaceIds: [],
          selectedWorkspaceId: "repo",
        },
      }),
    );

    expect(blocker?.reason).toBe("Fix 2 Git provider field errors before saving.");
  });

  test("returns runtime focus metadata for an executable blocker", () => {
    const blocker = getSettingsSaveBlocker(
      createValidation({
        runtimeAvailability: { hasErrors: true, errorCount: 1, invalidKind: "codex" },
      }),
    );

    expect(blocker).toEqual({
      reason: "Fix 1 runtime executable error before saving.",
      runtimeKind: "codex",
    });
  });

  test("blocks save while a reusable prompt field is invalid", () => {
    const blocker = getSettingsSaveBlocker(
      createValidation({ reusablePrompts: { hasErrors: true, errorCount: 1 } }),
    );

    expect(blocker?.reason).toBe("Fix 1 reusable prompt field error before saving.");
  });

  test("returns no blocker for valid settings", () => {
    expect(getSettingsSaveBlocker(createValidation())).toBeNull();
  });
});

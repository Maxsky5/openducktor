import type { SettingsSaveValidation } from "./settings-modal-save-policy";

/** The checks of a settings form that can save. */
export const createValidation = (
  overrides: Partial<SettingsSaveValidation> = {},
): SettingsSaveValidation => ({
  openCodePermissions: [],
  gitProvider: {
    errorCount: 0,
    invalidWorkspaceIds: [],
    selectedWorkspaceId: null,
  },
  prompt: { errorCount: 0 },
  customAgentRoles: { errorCount: 0 },
  worktreeCopyPaths: { errorCount: 0 },
  reusablePrompts: { errorCount: 0 },
  runtimeRequest: { isPending: false, error: null },
  runtimeAvailability: { errorCount: 0, invalidKind: null },
  hasUnacknowledgedCodexDangerousSettings: false,
  ...overrides,
});

import type { SettingsSaveValidation } from "./settings-modal-save-policy";

/** The checks of a settings form that can save. */
export const createValidation = (
  overrides: Partial<SettingsSaveValidation> = {},
): SettingsSaveValidation => ({
  openCodePermissions: [],
  gitProvider: {
    hasErrors: false,
    errorCount: 0,
    invalidWorkspaceIds: [],
    selectedWorkspaceId: null,
  },
  prompt: { hasErrors: false, errorCount: 0 },
  customAgentRoles: { hasErrors: false, errorCount: 0 },
  worktreeCopyPaths: { errorCount: 0 },
  reusablePrompts: { hasErrors: false, errorCount: 0 },
  runtimeRequest: { isPending: false, error: null },
  runtimeAvailability: { hasErrors: false, errorCount: 0, invalidKind: null },
  hasUnacknowledgedCodexDangerousSettings: false,
  ...overrides,
});

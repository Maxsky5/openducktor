import type { CodexRoleOverride, CodexRuntimeConfig } from "@openducktor/contracts";

const collectDangerousSelectionKeys = (config: CodexRuntimeConfig): string[] => {
  const keys: string[] = [];
  const appendPolicy = (scope: string, policy: CodexRoleOverride | undefined) => {
    if (policy?.sandboxMode === "danger-full-access") {
      keys.push(`${scope}.sandboxMode`);
    }
    if (policy?.approvalPolicy === "never") {
      keys.push(`${scope}.approvalPolicy`);
    }
  };

  appendPolicy("defaults", config.defaults);

  for (const [role, policy] of Object.entries(config.roleOverrides)) {
    appendPolicy(`roleOverrides.${role}`, policy);
  }

  return keys.toSorted();
};

export const buildNewCodexDangerousSelectionKey = ({
  baseline,
  draft,
}: {
  baseline: CodexRuntimeConfig | null;
  draft: CodexRuntimeConfig;
}): string => {
  const draftKeys = collectDangerousSelectionKeys(draft);
  const baselineKeys = new Set(baseline ? collectDangerousSelectionKeys(baseline) : []);
  return draftKeys.filter((key) => !baselineKeys.has(key)).join("|");
};

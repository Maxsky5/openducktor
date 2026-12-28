import type { RepoPromptAppends, RepoPromptOverrides } from "@openducktor/contracts";

export const preparePromptOverridesForSave = (
  overrides: RepoPromptOverrides,
): RepoPromptOverrides =>
  Object.fromEntries(
    Object.entries(overrides).map(([key, { template, baseVersion, enabled }]) => [
      key,
      { template: template.trim(), baseVersion, enabled: enabled !== false },
    ]),
  );

/** An append with only blank text adds nothing, so Save removes it. */
export const preparePromptAppendsForSave = (appends: RepoPromptAppends): RepoPromptAppends =>
  Object.fromEntries(
    Object.entries(appends).flatMap(([key, append]) => {
      const text = append.text.trim();
      return text ? [[key, { text, enabled: append.enabled }] as const] : [];
    }),
  );

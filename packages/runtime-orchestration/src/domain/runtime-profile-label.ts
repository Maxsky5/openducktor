/** Formats a runtime profile for user-facing messages without repeating the default harness label. */
export const formatRuntimeProfileLabel = (harnessLabel: string, profileName: string): string =>
  profileName === harnessLabel ? harnessLabel : `${harnessLabel} (${profileName})`;

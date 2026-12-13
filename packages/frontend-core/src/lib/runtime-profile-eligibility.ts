import type { RuntimeKind } from "@openducktor/contracts";

/**
 * True when a runtime profile can appear in a model picker. A profile with a host status follows
 * the user setting, so a profile disabled in Settings never appears. A profile without a status,
 * such as one that a legacy host does not report, follows the available runtime kinds.
 */
export const isRuntimeProfileEnabled = (
  status: { readonly enabled: boolean } | null | undefined,
  runtimeKind: RuntimeKind,
  availableKinds: ReadonlySet<RuntimeKind>,
): boolean => (status ? status.enabled : availableKinds.has(runtimeKind));

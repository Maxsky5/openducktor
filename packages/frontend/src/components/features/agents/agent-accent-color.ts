import type { RuntimeKind } from "@openducktor/contracts";

/** The theme defines one accent token for each runtime kind. */
export const resolveAgentSessionAccentColor = ({
  runtimeKind,
}: {
  runtimeKind?: RuntimeKind | null;
}): string | undefined => (runtimeKind ? `var(--odt-runtime-accent-${runtimeKind})` : undefined);

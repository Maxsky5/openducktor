import type { SessionToolTarget } from "@openducktor/frontend-core/sessions/messages/session-tool-call";

/** True when the session of a tool call shows as a chip that takes clicks. */
export const hasSessionToolChip = (target: SessionToolTarget | null): boolean =>
  target?.address != null || target?.sessionId != null;

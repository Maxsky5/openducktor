import type { AgentSessionLiveRef, AgentSessionLiveSnapshot } from "@openducktor/contracts";

/** The live snapshot of an idle session without pending input. */
export const liveSessionSnapshot = (
  ref: AgentSessionLiveRef,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref,
  activity: "idle",
  title: "Session",
  startedAt: "2026-10-01T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});

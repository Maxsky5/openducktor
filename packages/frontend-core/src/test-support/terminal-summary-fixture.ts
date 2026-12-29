import type { TerminalSummary } from "@openducktor/contracts";

/** A running shell of `task-1` that the user started. Tests replace the fields they need. */
export const terminalSummaryFixture = (
  terminalId: string,
  overrides: Partial<TerminalSummary> = {},
): TerminalSummary => ({
  terminalId,
  label: "Shell",
  context: { workspaceId: "repo", taskId: "task-1" },
  initialWorkingDir: "/repo",
  createdAt: "2026-10-18T00:00:00.000Z",
  lifecycle: "running",
  exit: null,
  startedBy: "user",
  ...overrides,
});

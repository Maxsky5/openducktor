import type { RunnerSummary, RuntimeDescriptor } from "@openducktor/contracts";
import { runnerStatusLabel } from "../connection/runner-selection";
import type { HostRuntimeStatusContextValue, RunnerRuntimeStatus } from "../types/session-slices";
import { listRuntimes } from "./diagnostics-host-model";

export type RunnerProblem = { tone: "warning" | "critical"; label: string };

const findProblem = (
  runner: RunnerSummary,
  runtimeStatus: RunnerRuntimeStatus,
  runtimeDefinitions: RuntimeDescriptor[],
): RunnerProblem | null => {
  // The user revoked this runner on purpose, so it needs no attention.
  if (runner.status === "revoked") return null;
  if (runner.status !== "online") {
    return { tone: "warning", label: runnerStatusLabel(runner) };
  }
  if (runtimeStatus.streamError !== null || runtimeStatus.readError !== null) {
    return { tone: "warning", label: "Runtime status unavailable" };
  }
  const failed = listRuntimes({ runtimeStatus, runtimeDefinitions }).filter(
    ({ status }) => status?.state === "error",
  ).length;
  if (failed > 0) {
    return {
      tone: "critical",
      label: failed === 1 ? "1 runtime error" : `${failed} runtime errors`,
    };
  }
  return runtimeStatus.snapshot?.mcpBridge?.state === "failed"
    ? { tone: "critical", label: "MCP bridge error" }
    : null;
};

/**
 * The runners with a known problem, each with a short text. PATH and Git checks run only for the
 * selected runner, so a runner without a problem here is not proved healthy.
 */
export const collectRunnerProblems = ({
  runners,
  forRunner,
  runtimeDefinitions,
}: {
  runners: readonly RunnerSummary[];
  forRunner: HostRuntimeStatusContextValue["forRunner"];
  runtimeDefinitions: RuntimeDescriptor[];
}): ReadonlyMap<string, RunnerProblem> => {
  const problems = new Map<string, RunnerProblem>();
  for (const runner of runners) {
    const problem = findProblem(runner, forRunner(runner.runnerId), runtimeDefinitions);
    if (problem !== null) problems.set(runner.runnerId, problem);
  }
  return problems;
};

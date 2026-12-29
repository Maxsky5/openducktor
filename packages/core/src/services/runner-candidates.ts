import type { RunnerSummary, RunnerWorkspaceRef } from "@openducktor/contracts";

/** Only for an implicit choice. Count offline runners and never redirect an existing owner. */
export const runnerCandidates = (
  runners: readonly RunnerSummary[],
  checkouts?: readonly Pick<RunnerWorkspaceRef, "runnerId">[],
) => {
  const bound = checkouts && new Set(checkouts.map(({ runnerId }) => runnerId));
  return runners.filter(
    ({ runnerId, status }) => status !== "revoked" && (!bound || bound.has(runnerId)),
  );
};

import type { AgentAssetRuntimeSnapshot } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import type { ReactElement } from "react";
import { Alert } from "@/components/ui/alert";
import { runtimeLabel } from "./agent-asset-labels";

export function AgentAssetRuntimeStatus({
  snapshots,
}: {
  snapshots: readonly AgentAssetRuntimeSnapshot[];
}): ReactElement | null {
  const problems = snapshots.flatMap(({ runtimeKind, assets }) =>
    assets.status === "failed" || assets.status === "unavailable"
      ? [{ runtimeKind, reason: assets.reason, failed: assets.status === "failed" }]
      : [],
  );
  if (problems.length === 0) return null;
  return (
    <Alert variant="warning" role="status" aria-label="Runtime status" className="flex-col gap-2">
      {problems.map((problem) => (
        <p key={problem.runtimeKind}>
          <span className="font-medium">{runtimeLabel(problem.runtimeKind)}:</span>{" "}
          {problem.failed ? "Assets did not load. " : "Not available. "}
          {problem.reason}
        </p>
      ))}
    </Alert>
  );
}

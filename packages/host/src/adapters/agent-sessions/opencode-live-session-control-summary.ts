import {
  type AgentSessionContextUsage,
  type AgentSessionLiveRef,
  type RunnerWorkspaceRef,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { type AgentSessionSummary, toClientRepositoryScope } from "@openducktor/core";
import { HostValidationError } from "../../effect/host-errors";
import type { OpenCodeRuntimeInstance } from "./opencode-live-session-normalization";
import {
  openCodeActivityForPending,
  type OpenCodeLiveSnapshotInput,
  type OpenCodeLiveSession,
  parseOpenCodeLiveSnapshot,
} from "./opencode-live-session-state-policy";

/** The ref of a control summary. A native summary does not name its workspace checkout. */
export const openCodeControlRef = (
  scope: RunnerWorkspaceRef,
  summary: Pick<AgentSessionSummary, "workingDirectory" | "externalSessionId">,
): AgentSessionLiveRef => ({
  runnerId: scope.runnerId,
  workspaceId: scope.workspaceId,
  runtimeKind: "opencode",
  workingDirectory: summary.workingDirectory,
  externalSessionId: summary.externalSessionId,
});

export const toOpenCodeLiveSession = ({
  runtime,
  scope,
  summary,
  previous,
  contextUsage,
  keepActivity,
}: {
  runtime: OpenCodeRuntimeInstance;
  /** The workspace checkout of the request. A native summary does not name it. */
  scope: RunnerWorkspaceRef;
  summary: AgentSessionSummary;
  previous: OpenCodeLiveSession | undefined;
  contextUsage: AgentSessionContextUsage | undefined;
  keepActivity: boolean;
}): OpenCodeLiveSession => {
  if (summary.runtimeKind !== "opencode") {
    throw new HostValidationError({
      field: "runtimeKind",
      message: `OpenCode runtime '${runtime.runtimeId}' returned runtime kind '${summary.runtimeKind}'.`,
      details: { runtimeId: runtime.runtimeId },
    });
  }
  const ref = openCodeControlRef(scope, summary);
  const summaryActivity =
    summary.status === "starting" || summary.status === "running" ? "running" : "idle";
  // A summary status can be older than the live events. Keep the current activity
  // for a control result that does not describe the turn, such as a title update.
  const runtimeActivity = keepActivity && previous ? previous.runtimeActivity : summaryActivity;
  const snapshotInput: OpenCodeLiveSnapshotInput = {
    ref,
    activity: runtimeActivity,
    title: summary.title ?? previous?.snapshot.title ?? OPENCODE_RUNTIME_DESCRIPTOR.label,
    startedAt: summary.startedAt,
    pendingApprovals: previous?.snapshot.pendingApprovals ?? [],
    pendingQuestions: previous?.snapshot.pendingQuestions ?? [],
    contextUsage: contextUsage ?? previous?.snapshot.contextUsage ?? null,
  };
  if (summary.sessionAssociation.kind === "repository") {
    snapshotInput.repositoryScope = toClientRepositoryScope(summary.sessionAssociation);
  }
  // A kept activity keeps its status read failure, because the summary does not confirm it.
  const statusUnavailableReason = keepActivity ? previous?.snapshot.statusUnavailableReason : null;
  if (statusUnavailableReason) {
    snapshotInput.statusUnavailableReason = statusUnavailableReason;
  }
  const session: OpenCodeLiveSession = {
    runtimeActivity,
    snapshot: parseOpenCodeLiveSnapshot(snapshotInput, "opencode-live-session.control-summary"),
  };
  if (summary.sessionAssociation.kind !== "unbound")
    session.sessionScope = summary.sessionAssociation;
  session.snapshot = parseOpenCodeLiveSnapshot(
    { ...session.snapshot, activity: openCodeActivityForPending(session) },
    "opencode-live-session.control-activity",
  );
  return session;
};

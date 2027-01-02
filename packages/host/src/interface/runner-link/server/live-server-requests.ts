import type {
  OdtToolSupport,
  AgentSessionAuthorizedRoot,
  AgentSessionControlSummary,
  AgentSessionResumeIntent,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type {
  SESSION_AUTOMATION_SERVER_REQUESTS,
  SESSION_SERVER_REQUESTS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  readOnlyRejectionWith,
  readSessionRolePolicies,
} from "../../../application/agent-sessions/session-role-policies";
import type { createSessionTurnPreparation } from "../../../application/agent-sessions/session-turn-preparation";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import type { HostError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import type { RuntimeProfileSessionsPort } from "../../../ports/runtime-profile-store-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";

/** The server requests of the live sessions of a runner. */
export type LiveServerRequestHandlers = OperationHandlers<
  typeof SESSION_SERVER_REQUESTS & typeof SESSION_AUTOMATION_SERVER_REQUESTS
>;

export type LiveServerRequestsInput = {
  readonly toolSupport: OdtToolSupport;
  readonly readSessionRootRefs: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  readonly workspaceWorkflows: Pick<WorkspaceWorkflowPort, "sessionTaskWorkflow">;
  readonly profiles: Pick<RuntimeProfileSessionsPort, "findSessionProfileId">;
  readonly admission: Pick<
    WorkspaceAdmissionService,
    "acquireProcessStart" | "releaseProcessStart" | "checkProcessStart"
  >;
  /** The prompt settings of the read-only rejection text of a workflow approval. */
  readonly promptSettings: ReturnType<typeof createSessionTurnPreparation>["promptSettings"];
  readonly resumeSession: (
    intent: AgentSessionResumeIntent,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly readAutoResumeEnabled: () => Effect.Effect<boolean, HostError>;
  /** The open workspaces of the server. The runner keeps their checkouts. */
  readonly listOpenWorkspaceIds: () => Effect.Effect<string[], HostError>;
};

/**
 * Serves the server data that the live sessions of a runner read, with the server services that
 * served them in one process.
 */
export const createLiveServerRequests = (
  input: LiveServerRequestsInput,
): LiveServerRequestHandlers => {
  return {
    "session.rootsRead": ({ scope }) =>
      input
        .readSessionRootRefs(scope)
        .pipe(
          Effect.map((roots) =>
            input.toolSupport.subagents
              ? roots
              : roots.filter((root) => !root.sessionScope.subagent),
          ),
        ),
    "session.policyRead": ({ workspaceId, sessions, includeRejection }) =>
      readSessionRolePolicies(
        input.workspaceWorkflows.sessionTaskWorkflow,
        workspaceId,
        sessions,
        input.toolSupport,
        includeRejection ? readOnlyRejectionWith(input.promptSettings) : undefined,
      ).pipe(Effect.map((reads) => ({ sessions: reads }))),
    "session.profileRead": (query) => input.profiles.findSessionProfileId(query),
    // The start counts while the call runs. A cancel of the runner or a closed link interrupts the
    // call, and the release runs.
    "admission.processStartHold": ({ workspaceId }, _signal, emit) =>
      Effect.acquireUseRelease(
        input.admission.acquireProcessStart(workspaceId),
        () => Effect.sync(() => emit?.({ type: "admitted" })).pipe(Effect.andThen(Effect.never)),
        () => Effect.sync(() => input.admission.releaseProcessStart(workspaceId)),
      ),
    "admission.processStartCheck": ({ workspaceId }) =>
      input.admission.checkProcessStart(workspaceId),
    "session.resume": ({ intent }) => input.resumeSession(intent),
    "settings.autoResumeRead": () =>
      input.readAutoResumeEnabled().pipe(Effect.map((enabled) => ({ enabled }))),
    "workspace.openScopesRead": () =>
      input.listOpenWorkspaceIds().pipe(Effect.map((workspaceIds) => ({ workspaceIds }))),
  };
};

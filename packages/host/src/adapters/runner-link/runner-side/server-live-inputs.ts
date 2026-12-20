import type {
  AgentSessionControlSummary,
  AgentSessionResumeIntent,
  HostEventEnvelope,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver, WorkflowRolePolicyScope } from "@openducktor/core";
import { Effect } from "effect";
import { parseClaudeTranscriptTarget } from "../../claude/claude-agent-sdk-subagent-transcripts";
import { serverCaller } from "../link-caller";
import { holdOverLink } from "../link-hold";
import type {
  AgentSessionLiveStateService,
  CreateAgentSessionLiveStateServiceInput,
} from "../../../application/agent-sessions/agent-session-live-state-service.types";
import {
  createSessionProfileResolver,
  type SessionProfileIdLookup,
  type SessionProfileLookupRef,
} from "../../../application/agent-sessions/session-profile-resolver";
import type { RunnerSessionRolePolicies } from "../../../application/agent-sessions/session-role-policies";
import {
  HOST_ERRORS,
  HostInvariantError,
  HostValidationError,
  type HostError,
} from "../../../effect/host-errors";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { AgentSessionPersistencePort } from "../../../ports/agent-session-persistence-port";
import type { ProcessStartAdmissionPort } from "../../../ports/process-start-admission-port";
import type { projectHandoffEnvelope } from "../../../application/agent-sessions/runtime-handoff-history";

/**
 * The server data and reports of the live sessions of the runner. Each one is a server request or
 * a journaled session fact, so the live sessions reach the server only through the runner link.
 */
export type NodeRunnerLiveInputs = {
  /** The role policies of the runner, which its runtime adapters and approvals read. */
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  readonly primeRolePolicies: NonNullable<
    CreateAgentSessionLiveStateServiceInput["primeRolePolicies"]
  >;
  readonly readSessionRootRefs: NonNullable<
    CreateAgentSessionLiveStateServiceInput["readSessionRootRefs"]
  >;
  /** Builds the profile lookup of a session: started sessions first, then saved sessions. */
  readonly createSessionProfileIdResolver: (
    getLive: () => Pick<AgentSessionLiveStateService, "readStartedRoots">,
  ) => SessionProfileIdLookup;
  /**
   * The workspace admission of the server, for the runtime and terminal starts. Each start holds a
   * server request until it ends.
   */
  readonly processStartAdmission: ProcessStartAdmissionPort;
  /** Journals the session facts of each published live change. */
  readonly persistence: AgentSessionPersistencePort;
  /** Sends a host event of the runner, such as a live change, to the clients of the server. */
  readonly publishHostEvent: (envelope: HostEventEnvelope) => void;
  /** Sends the host events of one batch of live changes as one batch. */
  readonly batchHostEvents: ServerLinkPort["batchHostEvents"];
  /** The reply text of a rejected approval of a read-only workflow role, for the approval policy. */
  readonly readReadOnlyRejection: (
    scope: WorkflowRolePolicyScope,
  ) => Effect.Effect<string, HostError>;
  /** The resume of the Resume button, which the server runs, for the auto-resume. */
  readonly resumeSession: (
    intent: AgentSessionResumeIntent,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly readAutoResumeEnabled: () => Effect.Effect<boolean, HostError>;
  /** Reads the saved setting of the composer predictions. */
  readonly readComposerPredictionsEnabled: () => Effect.Effect<boolean, HostError>;
  /** The workspace checkouts of the open workspaces. */
  readonly listOpenWorkspaceScopes: () => Effect.Effect<RunnerWorkspaceRef[], HostError>;
  /** The saved receipt of a handoff user message, which the live state reads before it publishes. */
  readonly readHandoffReceipt: Parameters<typeof projectHandoffEnvelope>[1];
};

/** A Claude subagent transcript belongs to the profile of its session. */
const normalizeClaudeTranscriptSessionRef = (
  ref: SessionProfileLookupRef,
): SessionProfileLookupRef | null => {
  if (ref.runtimeKind !== "claude") return null;
  const target = parseClaudeTranscriptTarget(ref.externalSessionId);
  return target.subpath ? { ...ref, externalSessionId: target.sessionId } : null;
};

export const createRunnerLiveInputs = (
  link: Pick<ServerLinkPort, "server" | "publishHostEvent" | "batchHostEvents">,
  rolePolicies: RunnerSessionRolePolicies,
  /** The session facts that the runner journals. */
  sessionFacts: Pick<NodeRunnerLiveInputs, "persistence">,
  /** The checkouts of the runner store. */
  checkouts: Pick<RunnerWorkspaceCheckoutsPort, "runnerId" | "list">,
): NodeRunnerLiveInputs => {
  const request = serverCaller(link.server, HOST_ERRORS);
  return {
    ...sessionFacts,
    resolveWorkflowRolePolicy: rolePolicies.resolve,
    primeRolePolicies: (scope, roots) =>
      Effect.gen(function* () {
        const workspaceId = scope.workspaceId;
        for (const root of roots) {
          const { sessionScope: scope, externalSessionId } = root;
          if (scope.kind === "workflow" && scope.subagent)
            rolePolicies.prime(
              { ...scope, externalSessionId },
              {
                status: "bound",
                policy: scope.subagent.binding.rolePolicy,
                readOnlyRejection: null,
              },
            );
        }
        const lacking = roots.flatMap((root) =>
          root.sessionScope.kind === "workflow" &&
          rolePolicies.lacks({ ...root.sessionScope, externalSessionId: root.externalSessionId })
            ? [
                {
                  taskId: root.sessionScope.taskId,
                  role: root.sessionScope.role,
                  externalSessionId: root.externalSessionId,
                },
              ]
            : [],
        );
        if (lacking.length === 0) return;
        const { sessions } = yield* request("session.policyRead", {
          workspaceId,
          sessions: lacking,
          includeRejection: false,
        });
        lacking.forEach((session, index) => {
          const read = sessions[index];
          if (read) rolePolicies.prime({ ...session, workspaceId }, read);
        });
      }),
    readSessionRootRefs: ({ runnerId, workspaceId }) =>
      request("session.rootsRead", { scope: { runnerId, workspaceId } }),
    createSessionProfileIdResolver: (getLive) =>
      createSessionProfileResolver({
        profileStore: {
          findSessionProfileId: (input) =>
            serverCaller(link.server, [HostValidationError])("session.profileRead", input),
        },
        readStartedRoots: (scope) => getLive().readStartedRoots(scope),
        normalizeSessionRef: normalizeClaudeTranscriptSessionRef,
      }).findPersistedProfileId,
    processStartAdmission: {
      // The server counts the start while the call runs. The release cancels the call. A closed
      // link also ends the call, and the server then no longer counts the start.
      run: (workspaceId, start) =>
        Effect.acquireUseRelease(
          holdOverLink("server", "admission.processStartHold", (held: (value: void) => void) =>
            request("admission.processStartHold", { workspaceId }, () => held()),
          ),
          () => start,
          (hold) => hold.release,
        ),
      check: (workspaceId) =>
        request("admission.processStartCheck", { workspaceId }).pipe(Effect.asVoid),
    },
    publishHostEvent: link.publishHostEvent,
    batchHostEvents: link.batchHostEvents,
    readReadOnlyRejection: ({ workspaceId, ...session }) =>
      Effect.gen(function* () {
        const { sessions } = yield* request("session.policyRead", {
          workspaceId,
          sessions: [session],
          includeRejection: true,
        });
        const read = sessions[0];
        if (read?.status === "rejected")
          return yield* new HostValidationError({ field: read.field, message: read.message });
        if (read === undefined || read.readOnlyRejection === null)
          return yield* new HostInvariantError({
            invariant: "session_policy_read_rejection",
            message: "The server read no read-only rejection for the session.",
          });
        return read.readOnlyRejection;
      }),
    resumeSession: (intent) => request("session.resume", { intent }),
    readAutoResumeEnabled: () =>
      request("settings.autoResumeRead", {}).pipe(Effect.map(({ enabled }) => enabled)),
    readComposerPredictionsEnabled: () =>
      request("settings.configRead", { workspaceIds: [] }).pipe(
        Effect.map((config) => config.chat.composerPredictions),
      ),
    // The server lists the open workspaces, and the runner keeps those that have a checkout here.
    listOpenWorkspaceScopes: () =>
      Effect.all(
        [request("workspace.openScopesRead", {}), checkouts.list(), checkouts.runnerId()],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([{ workspaceIds }, local, runnerId]) => {
          const checkedOut = new Set(local.map(({ workspaceId }) => workspaceId));
          return workspaceIds.flatMap((workspaceId) =>
            checkedOut.has(workspaceId) ? [{ runnerId, workspaceId }] : [],
          );
        }),
      ),
    readHandoffReceipt: ({ sessionRef, messageId, message }) =>
      request("handoff.receiptRead", { sessionRef, messageId, message }),
  };
};

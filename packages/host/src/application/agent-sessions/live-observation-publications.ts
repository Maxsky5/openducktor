import { LAUNCH_FAILURE_ID_PREFIX } from "./launch-failure-id";
import type {
  AgentSessionControlSummary,
  AgentSessionLiveEnvelope,
  RuntimeProfileId,
  SessionMcpNotice,
} from "@openducktor/contracts";
import type { SessionRef } from "@openducktor/core";
import { Clock, Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionControlLaunchSummary,
  AgentSessionLiveAdapterChange,
} from "../../ports/agent-session-live-adapter-port";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service.types";
import type { createLiveSessionStartAdmission } from "./live-session-start-admission";
import type { createLiveWorkflowObservations } from "./live-workflow-observations";
import type { SerialLane } from "../../effect/serial-gate";

/** Retains host-owned observations and publishes them in live order, under the coordinator. */
export const createLiveObservationPublications = ({
  coordinator,
  observations,
  publishChanges,
  publishEnvelope,
  readSession,
}: {
  coordinator: SerialLane;
  observations: ReturnType<typeof createLiveWorkflowObservations>;
  readSession: AgentSessionLiveStateService["read"];
  publishChanges: (
    changes: ReadonlyArray<AgentSessionLiveAdapterChange>,
  ) => Effect.Effect<void, HostError>;
  publishEnvelope: (envelope: AgentSessionLiveEnvelope) => Effect.Effect<void, HostError>;
}): Pick<
  AgentSessionLiveStateService,
  | "publishOperation"
  | "retainOperation"
  | "publishUsageLimitAutoResume"
  | "publishTaskSessionRecords"
  | "reportPersistenceFault"
  | "reportApprovalPolicyFailure"
  | "reportLaunchFailure"
  | "publishHostApprovals"
> => ({
  // A fault changes no live state and carries no live sequence, so it needs no coordinator.
  reportPersistenceFault: (ref, message) =>
    publishEnvelope({
      type: "fault",
      runnerId: ref.runnerId,
      workspaceId: ref.workspaceId,
      ref,
      operation: "agent-session.persist",
      message,
    }),
  reportApprovalPolicyFailure: (ref, message) =>
    coordinator.run(
      Effect.gen(function* () {
        observations.approvalFailure(
          ref,
          message,
          new Date(yield* Clock.currentTimeMillis).toISOString(),
        );
        const observed = yield* readSession(ref);
        if (observed.type === "live")
          yield* publishChanges([{ type: "session_upsert", snapshot: observed.session }]);
      }),
    ),
  publishHostApprovals: (ref, requests) =>
    coordinator.run(
      Effect.gen(function* () {
        observations.setHostApprovals(ref, requests);
        const observed = yield* readSession(ref);
        if (observed.type !== "live") {
          observations.setHostApprovals(ref, []);
          return false;
        }
        yield* publishChanges([{ type: "session_upsert", snapshot: observed.session }]);
        return true;
      }),
    ),
  reportLaunchFailure: (ref, message) =>
    coordinator.run(
      Effect.gen(function* () {
        // Without a live session nothing shows the failure, so the caller must report it.
        const observed = yield* readSession(ref);
        if (observed.type !== "live") return null;
        const failure = {
          messageId: `${LAUNCH_FAILURE_ID_PREFIX}${crypto.randomUUID()}`,
          message,
          timestamp: new Date(yield* Clock.currentTimeMillis).toISOString(),
        };
        observations.launchFailure(ref, failure);
        // A launch failure is host state, not a runtime event, so it must not end the turn.
        yield* publishChanges([{ type: "session_upsert", snapshot: observed.session }]);
        return failure.messageId;
      }),
    ),
  publishTaskSessionRecords: (ref, records) =>
    coordinator.run(
      Effect.gen(function* () {
        // Bind ownership with current activity before a native event can pass this publication.
        const observed = yield* readSession(ref);
        const envelope: Extract<
          AgentSessionLiveEnvelope,
          { type: "task_session_records_updated" }
        > = {
          type: "task_session_records_updated",
          runnerId: ref.runnerId,
          ...records,
        };
        if (observed.type === "live") envelope.liveSession = observed.session;
        yield* publishEnvelope(envelope);
      }),
    ),
  publishOperation: (envelope) =>
    coordinator.run(
      Effect.gen(function* () {
        observations.accept(envelope);
        yield* publishEnvelope(envelope);
      }),
    ),
  retainOperation: (observation) =>
    coordinator.run(
      Effect.sync(() => observations.accept({ type: "session_operation_updated", observation })),
    ),
  publishUsageLimitAutoResume: (ref, autoResume) =>
    coordinator.run(
      Effect.suspend(() =>
        observations.autoResume(ref, autoResume)
          ? publishEnvelope({ type: "usage_limit_auto_resume_updated", ref, autoResume })
          : Effect.void,
      ),
    ),
});

export const createLaunchMcpNoticeWrapper = ({
  coordinator,
  observations,
  publishChanges,
  readSession,
  withStartAdmission,
}: {
  coordinator: SerialLane;
  observations: ReturnType<typeof createLiveWorkflowObservations>;
  readSession: AgentSessionLiveStateService["read"];
  publishChanges: (
    changes: ReadonlyArray<AgentSessionLiveAdapterChange>,
  ) => Effect.Effect<void, HostError>;
  withStartAdmission: ReturnType<typeof createLiveSessionStartAdmission>;
}) => {
  const finalize = (
    workspaceId: string,
    summary: AgentSessionControlLaunchSummary,
    preLaunchNotices?: ReadonlyArray<SessionMcpNotice>,
  ): Effect.Effect<AgentSessionControlSummary, HostError> =>
    Effect.gen(function* () {
      const combined = [...(preLaunchNotices ?? []), ...(summary.mcpNotices ?? [])];
      const ref: SessionRef = {
        runnerId: summary.runnerId,
        workspaceId,
        runtimeKind: summary.runtimeKind,
        workingDirectory: summary.workingDirectory,
        externalSessionId: summary.externalSessionId,
      };
      yield* coordinator.run(
        Effect.gen(function* () {
          if (!observations.setMcpNotices(ref, combined)) return;
          const observed = yield* readSession(ref);
          if (observed.type === "live") {
            yield* publishChanges([{ type: "session_upsert", snapshot: observed.session }]);
          }
        }),
      );
      const { mcpNotices: _mcpNotices, ...controlSummary } = summary;
      return controlSummary;
    });

  return <
    Input extends {
      runnerId: string;
      workspaceId: string;
      runtimeKind: SessionRef["runtimeKind"];
      runtimeProfileId?: RuntimeProfileId | undefined;
      externalSessionId?: string | undefined;
      preLaunchMcpNotices?: ReadonlyArray<SessionMcpNotice> | undefined;
    },
  >(
    run: (
      input: Input,
      runtimeProfileId: RuntimeProfileId,
    ) => Effect.Effect<AgentSessionControlLaunchSummary, HostError>,
  ) =>
    withStartAdmission((input: Input, runtimeProfileId: RuntimeProfileId) =>
      run(input, runtimeProfileId).pipe(
        Effect.flatMap((summary) =>
          finalize(input.workspaceId, summary, input.preLaunchMcpNotices),
        ),
      ),
    );
};

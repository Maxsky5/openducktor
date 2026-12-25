import type {
  RuntimeSessionScope,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { AgentSessionSummary, AgentSessionTitleUpdateResult } from "@openducktor/core";
import { Effect } from "effect";
import {
  toAgentSessionControlLaunchSummary,
  toStartedSessionRoot,
} from "../../application/agent-sessions/agent-session-control-summary";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";
import { baselineLiveSessionChanges } from "../../application/agent-sessions/baseline-live-session-changes";
import type { createClaudeLiveSessionState } from "./claude-live-session-state";
import type {
  ClaudeControlTarget,
  createClaudeLiveSessionEventCoordinator,
} from "./claude-live-session-event-coordinator";
import { commitTitleUpdate } from "../../application/agent-sessions/agent-session-title-update";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionControlLaunchSummary,
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterMutation,
  AgentSessionTitleUpdateOutcome,
} from "../../ports/agent-session-live-adapter-port";

type SummaryOptions = {
  readonly sessionScope?: RuntimeSessionScope;
  readonly parentExternalSessionId?: string;
  readonly keepActivity?: boolean;
  readonly provenance?: AgentSessionLiveAdapterChange["provenance"];
};

type CommitMutation = <Value>(
  operation: string,
  mutation: () => AgentSessionLiveAdapterMutation<Value>,
) => Effect.Effect<Value, HostError>;

type EventCoordinator = ReturnType<typeof createClaudeLiveSessionEventCoordinator>;

export const createClaudeControlRunner = ({
  coordinator: { hasNativeControl, runControlMutation, runNativeControl, runSessionClosure },
  isAttached,
  commit,
  applyControlSummary,
  reportProjectionFailure,
  removeSession,
}: {
  coordinator: EventCoordinator;
  isAttached: (externalSessionId: string) => boolean;
  commit: CommitMutation;
  applyControlSummary: ReturnType<typeof createClaudeLiveSessionState>["applyControlSummary"];
  reportProjectionFailure: (
    operation: string,
    scope: RunnerWorkspaceRef,
    failure: HostError,
  ) => Effect.Effect<void, HostError>;
  removeSession: ReturnType<typeof createClaudeLiveSessionState>["removeSession"];
}) => {
  const retainSummary = (
    operation: string,
    scope: RunnerWorkspaceRef,
    summary: AgentSessionSummary,
    options: SummaryOptions,
  ) =>
    commit(`${operation}.retain-summary`, () => {
      const changes = applyControlSummary(scope, summary, options);
      return {
        value: summary,
        admittedRoot: options.sessionScope
          ? toStartedSessionRoot(
              {
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
                sessionScope: options.sessionScope,
              },
              summary,
            )
          : undefined,
        changes: options.provenance === "baseline" ? baselineLiveSessionChanges(changes) : changes,
      };
    });
  return {
    runClosure: (
      operation: string,
      ref: AgentSessionLiveRef,
      run: Effect.Effect<void, HostError>,
    ) =>
      runSessionClosure(ref.externalSessionId, run, () =>
        commit(operation, () => ({
          value: undefined,
          changes: removeSession(ref),
        })),
      ),
    /**
     * Launches a session and retains its summary. `scope` is the workspace checkout of the
     * request. Summaries carry no workspace.
     */
    runSummary: (
      operation: string,
      scope: RunnerWorkspaceRef,
      target: ClaudeControlTarget,
      launch: (
        onSessionId: (externalSessionId: string) => void,
      ) => Effect.Effect<AgentSessionSummary, HostError>,
      options: SummaryOptions = {},
    ): Effect.Effect<AgentSessionControlLaunchSummary, HostError> =>
      runNativeControl(target, launch, (summary) =>
        retainSummary(operation, scope, summary, options).pipe(
          Effect.flatMap((retained) =>
            toAgentSessionControlLaunchSummary(retained, scope.runnerId, operation),
          ),
        ),
      ),
    /**
     * A model change attaches a session that is not attached, so it is a native control then. An
     * earlier start or stop can still change this, so the change is native behind one too.
     */
    runModelUpdate: (
      externalSessionId: string,
      update: Effect.Effect<void, HostError>,
    ): Effect.Effect<void, HostError> =>
      Effect.suspend(() =>
        isAttached(externalSessionId) && !hasNativeControl(externalSessionId)
          ? runControlMutation(externalSessionId, update)
          : runNativeControl({ externalSessionId }, () => update, Effect.succeed),
      ),
    runTitleUpdate: (
      operation: string,
      ref: AgentSessionLiveRef,
      run: () => Effect.Effect<AgentSessionTitleUpdateResult, HostError>,
    ): Effect.Effect<AgentSessionTitleUpdateOutcome, HostError> => {
      const scope = runnerWorkspaceScopeOf(ref);
      return runControlMutation(
        ref.externalSessionId,
        run().pipe(
          Effect.flatMap((result) =>
            commitTitleUpdate(
              result,
              (summary) => retainSummary(operation, scope, summary, { keepActivity: true }),
              (failure) => reportProjectionFailure(operation, scope, failure),
            ),
          ),
        ),
      );
    },
  };
};

export const createClaudeProjectionFailureReporter =
  (dependencies: { commit: CommitMutation }) =>
  (
    operation: string,
    { runnerId, workspaceId }: RunnerWorkspaceRef,
    failure: HostError,
  ): Effect.Effect<void, HostError> =>
    dependencies.commit(`${operation}.report-projection-failure`, () => ({
      value: undefined,
      changes: [
        {
          type: "fault",
          runnerId,
          workspaceId,
          operation,
          message: failure.message,
        },
      ],
    }));

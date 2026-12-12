import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  StartupOperationContext,
  StartupOperationSnapshot,
  StartupOwnership,
  StartupScope,
} from "@openducktor/contracts";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import type { QueryClient } from "@tanstack/react-query";
import { registerStartupLiveSource } from "../sessions/startup/startup-prepared-handoff";

/** Publishes the live target separately from the host command receipt. */
export function createStartupLiveSourceFake(
  queryClient: QueryClient,
  { holdPreparedPublication = false }: { holdPreparedPublication?: boolean } = {},
) {
  const listeners = new Map<string, (event: AgentSessionLiveEnvelope) => void>();
  const preparedEvents: Array<{ scope: RunnerWorkspaceRef; event: AgentSessionLiveEnvelope }> = [];
  let sequence = 0;
  const publish = (scope: RunnerWorkspaceRef, event: AgentSessionLiveEnvelope) =>
    listeners.get(runnerWorkspaceKey(scope))?.(event);
  const release = registerStartupLiveSource(queryClient, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async ({ runnerId, workspaceId }, listener) => {
      const key = runnerWorkspaceKey({ runnerId, workspaceId });
      listeners.set(key, listener);
      listener({
        type: "snapshot",
        runnerId,
        workspaceId,
        sequence,
        sessions: [],
        messageQueues: [],
      });
      return () => {
        listeners.delete(key);
      };
    },
  });
  return {
    publish,
    publishPrepared(): void {
      for (const { scope, event } of preparedEvents.splice(0)) publish(scope, event);
    },
    dispose: release,
    remove(ref: AgentSessionLiveRef): void {
      sequence += 1;
      publish(ref, { type: "session_removed", sequence, ref });
    },
    prepared(input: {
      context: StartupOperationContext;
      workspaceId: string;
      scope: StartupScope;
      ownership: Extract<StartupOwnership, { state: "saved" }>;
    }): StartupOperationSnapshot {
      const { target } = input.ownership;
      const runtime = target.runtimeSession;
      if (!runtime) throw new Error("A prepared fixture needs its native session.");
      const ref = {
        runnerId: runtime.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: runtime.runtimeKind,
        externalSessionId: runtime.externalSessionId,
        workingDirectory: runtime.workingDirectory,
      };
      sequence += 1;
      const event: AgentSessionLiveEnvelope = {
        type: "session_upsert",
        sequence,
        session: {
          ref,
          activity: "idle",
          startedAt: runtime.startedAt,
          title: "Started session",
          pendingApprovals: [],
          pendingQuestions: [],
          contextUsage: null,
        },
      };
      if (holdPreparedPublication) preparedEvents.push({ scope: ref, event });
      else publish(ref, event);
      return {
        ...input,
        hostInstanceId: "host",
        revision: 1,
        phase: "completed",
        steps: [],
        prepared: { ref, runtimeId: "runtime", liveStateSequence: sequence },
      };
    },
  };
}

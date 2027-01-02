import {
  isNoProjectWorkspace,
  runnerSupportsWorkspace,
  type AgentSessionLiveRef,
} from "@openducktor/contracts";
import {
  RUNNER_DURABLE_JOURNAL,
  RUNNER_SIDE_CHAT_START_ID,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RunnerLifecyclePort } from "../../ports/runner-lifecycle-port";
import { withRunner, type RunnerConnection } from "../../ports/runner-registry-port";
import type { RunnerSettingsReadPort } from "../../ports/runner-settings-port";
import type { GlobalSettings, SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskPlacement } from "../../ports/task-repository-ports";
import type { AgentMessageDeliveryService } from "../agent-sessions/agent-message-delivery-service";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import type { SideChatCommands } from "../agent-sessions/side-chat-commands";
import type { TaskPlacementCoordinator } from "../tasks/worktrees/task-placement";
import { runnerFailure } from "./runner-failure";
import type { RunnerRegistry } from "./runner-registry";

type RecoveryServices = {
  runners: Pick<RunnerRegistry, "registry" | "setStatus">;
  runner: {
    lifecycle: Pick<RunnerLifecyclePort, "start">;
    sessionFacts: { awaitJournal(): Effect.Effect<void, HostError> };
    runnerSettings: Pick<RunnerSettingsReadPort, "readValues"> & {
      applyRunnerSettings(config: Pick<GlobalSettings, "chat">): Effect.Effect<void, HostError>;
    };
  };
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  pendingTasks(
    runnerId: string,
  ): Effect.Effect<readonly Omit<TaskPlacement, "runnerId">[], HostError>;
  taskPlacement: Pick<TaskPlacementCoordinator, "reconcile">;
  sideChats: Pick<SideChatCommands, "reconcileStarts"> | undefined;
  live: Pick<AgentSessionLiveControlPort, "readStartedRoots" | "refresh" | "list">;
  messageDelivery: Pick<
    AgentMessageDeliveryService,
    "holdRunner" | "listQueues" | "verifyRunner" | "observeAttached"
  >;
  logFailure(message: string): Effect.Effect<void>;
};

export const createRunnerRecovery = ({
  runners,
  runner,
  settingsConfig,
  pendingTasks,
  taskPlacement,
  sideChats,
  live,
  messageDelivery,
  logFailure,
}: RecoveryServices) => {
  const reconcileStarts = (runnerId: string) =>
    Effect.gen(function* () {
      for (const pending of yield* pendingTasks(runnerId)) {
        yield* taskPlacement
          .reconcile({ ...pending, runnerId })
          .pipe(
            Effect.catch((cause) =>
              logFailure(
                `Task ${pending.taskId} is waiting for runner ${runnerId}. Could not confirm its worktree. ${cause.message}`,
              ),
            ),
          );
      }
    });

  const recoverSessions = (connection: RunnerConnection, flushEvents: () => Effect.Effect<void>) =>
    withRunner(
      connection,
      Effect.gen(function* () {
        const { runnerId } = connection.authority;
        messageDelivery.holdRunner(runnerId);
        const attached: AgentSessionLiveRef[] = [];
        const durable = connection.capabilities.includes(RUNNER_DURABLE_JOURNAL);
        yield* runner.lifecycle.start();
        if (durable) yield* runner.sessionFacts.awaitJournal();
        const values = yield* runner.runnerSettings.readValues();
        if (values.runnerId !== runnerId) return yield* runnerFailure(runnerId, "runner_mismatch");
        const bindings = yield* runners.registry.listBindings({ runnerId });
        yield* reconcileStarts(runnerId);
        yield* runner.runnerSettings.applyRunnerSettings(yield* settingsConfig.readGlobalConfig());
        for (const scope of bindings) {
          const available = isNoProjectWorkspace(scope.workspaceId)
            ? runnerSupportsWorkspace(connection, scope.workspaceId)
            : values.checkouts.has(scope.workspaceId);
          if (!available) continue;
          if (connection.capabilities.includes(RUNNER_SIDE_CHAT_START_ID) && sideChats)
            yield* sideChats.reconcileStarts(scope, yield* live.readStartedRoots(scope));
          yield* live.refresh(scope);
          if (durable && messageDelivery.listQueues(scope).length) {
            for (const session of yield* live.list(scope)) attached.push(session.ref);
          }
        }
        if (durable) {
          yield* runner.sessionFacts.awaitJournal();
          yield* flushEvents();
          yield* messageDelivery.verifyRunner(runnerId);
        }
        return attached;
      }),
    );

  const recover = (connection: RunnerConnection, flushEvents: () => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const attached = yield* recoverSessions(connection, flushEvents);
      yield* runners.registry.check(connection);
      yield* runners.setStatus(connection, "online");
      // Publishing the status can yield to a replacement connection. Its queues are still on hold.
      if (runners.registry.isCurrent(connection))
        for (const ref of attached) messageDelivery.observeAttached(ref);
    });

  return { reconcileStarts, recover };
};

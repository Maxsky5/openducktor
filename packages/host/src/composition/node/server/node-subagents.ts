import { createHash, randomUUID } from "node:crypto";
import { Effect, Exit, FiberSet, Scope } from "effect";
import { createSubagentCoordinator } from "../../../application/subagents/subagent-coordinator";
import { createModelDiscovery } from "../../../application/subagents/model-discovery";
import { createSubagentEffortCheck } from "../../../application/subagents/subagent-effort";
import { createLiveSessionPublisher } from "../shared/runtime-lifecycle-publisher";
import type { AgentSessionLiveControlPort } from "../../../application/agent-sessions/agent-session-live-state-service";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { ModelSettingsService } from "../../../application/models/model-settings-service";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { NodeServerPorts } from "./node-server-ports";
import type { createNodeSessionMessageQueues } from "./node-session-message-queues";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import type { createNodeTaskSessionServices } from "./node-task-session-services";
import {
  causeMessage,
  type HostError,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";

/** Run links can arrive during runtime shutdown, after outbound delivery has stopped. */
export function createNodeSubagentPersistence(
  report: (error: HostOperationErrorAggregate) => Effect.Effect<void>,
) {
  const scope = Scope.makeUnsafe();
  const writes = Effect.runSync(Scope.provide(FiberSet.make<void>(), scope));
  const run = Effect.runSync(FiberSet.runtime(writes)());
  return {
    persist: (write: Effect.Effect<void, HostError>) => {
      run(
        write.pipe(
          Effect.catchCause((cause) =>
            report(
              new HostOperationError({
                operation: "subagent.persist",
                message: `Could not save the subagent relationship: ${causeMessage(cause)}`,
                cause,
              }),
            ),
          ),
        ),
      );
    },
    drain: () => FiberSet.awaitEmpty(writes).pipe(Effect.ensuring(Scope.close(scope, Exit.void))),
  };
}

export function createNodeSubagents(
  input: Pick<
    Parameters<typeof createSubagentCoordinator>[0],
    "settings" | "worktreeReads" | "turns" | "observeWork" | "onRunner" | "log"
  > & {
    runner: NodeServerPorts["runner"];
    assets: NodeTaskAssetServices;
    taskSessions: ReturnType<typeof createNodeTaskSessionServices>;
    live: AgentSessionLiveControlPort;
    messages: ReturnType<typeof createNodeSessionMessageQueues>;
    settingsConfig: SettingsConfigPort;
    modelSettings: Pick<ModelSettingsService, "readFavorites">;
    eventBus: HostEventBusPort;
    onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
  },
) {
  const { runner, assets, taskSessions, live, messages } = input;
  const { agentSessionCommandService: commands, agentRuntimeQueries } = taskSessions;
  const handoff = commands.handoff!;
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const { persist, drain } = createNodeSubagentPersistence(input.onBackgroundFailure);
  const { revokeStaleWorkStarts } = runner.live;
  const subagents = createSubagentCoordinator({
    onRunner: input.onRunner,
    settings: input.settings,
    store: assets.sideChats,
    owners: assets.workspaceSessionStore,
    turns: input.turns,
    tasks: assets.taskStore,
    awaitJournal: runner.sessionFacts.awaitJournal,
    persist,
    messages,
    runBackground: messages.runBackground,
    publish: createLiveSessionPublisher(input.eventBus),
    observeWork: input.observeWork,
    resolveOwner: handoff.resolveOwner,
    hasPendingHandoff: handoff.hasUnresolvedHandoff,
    readHistory: handoff.readHistory,
    admission: runner.sessionTools.runtimeAdmission,
    worktreeReads: input.worktreeReads,
    checkoutReads: runner.checkoutReads,
    live,
    runtime: { ...live, sendUserMessage: commands.sendUserMessage },
    revokeStaleWorkStarts,
    stopNative: (ref) => commands.stopSession(ref, { onValidated: revokeStaleWorkStarts }),
    reply: commands.replyQuestion,
    runSessionOperation: commands.runForkSourceOperation,
    releaseSession: commands.releaseSession,
    reattachSession: (target) => commands.resumeSession({ ...target, resumeMode: "reattach" }),
    log: input.log,
    policyFor: commands.policyFor,
    discover: createModelDiscovery({
      profiles: runner.runtimeProfiles,
      queries: agentRuntimeQueries,
      modelSettings: input.modelSettings,
      digest,
    }),
    requireEffort: createSubagentEffortCheck(agentRuntimeQueries),
    digest,
    newId: randomUUID,
    now: () => new Date().toISOString(),
  });
  return { subagents, drainSubagentWrites: drain };
}

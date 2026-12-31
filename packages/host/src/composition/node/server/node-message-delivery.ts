import { resolveRuntimeSteeringAvailability } from "@openducktor/core";
import { agentMessageSubmitInputSchema, resolveRuntimeProfileId } from "@openducktor/contracts";
import { createHash } from "node:crypto";
import { Effect, Exit, Fiber, FiberSet, Scope } from "effect";
import {
  type AgentMessageDeliveryDependencies,
  createAgentMessageDeliveryService,
} from "../../../application/agent-sessions/agent-message-delivery-service";
import {
  causeMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import type { SessionProfileIdLookup } from "../../../application/agent-sessions/session-profile-resolver";
import { resolveRuntimeDescriptor } from "../../../application/runtimes/runtime-request-resolution";
import { createLiveSessionPublisher } from "../shared/runtime-lifecycle-publisher";

/** Creates queued message delivery with a scope that owns its background deliveries. */
export const createNodeMessageDelivery = ({
  eventBus,
  onBackgroundFailure,
  runtimeRegistry,
  runtimeDefinitions,
  resolveSessionProfileId,
  commands,
  ...dependencies
}: Pick<
  AgentMessageDeliveryDependencies,
  "prepare" | "send" | "isWorkspaceBlocked" | "persistence" | "subagents"
> & {
  /** The command service that owns the message operations. It exists after this service. */
  readonly commands: () => {
    runMessageOperation: AgentMessageDeliveryDependencies["runOperation"];
    commitQueueResume: AgentMessageDeliveryDependencies["commitQueueResume"];
    prepareQueueResume: AgentMessageDeliveryDependencies["prepareQueueResume"];
    queueOwnership: {
      runQueueMaintenance: NonNullable<AgentMessageDeliveryDependencies["runQueueMaintenance"]>;
    };
  };
  readonly eventBus: HostEventBusPort;
  readonly onBackgroundFailure: (
    failure: HostOperationErrorAggregate,
  ) => Effect.Effect<void, never>;
  readonly runtimeRegistry: Pick<RuntimeRegistryPort, "status">;
  readonly runtimeDefinitions: RuntimeDefinitionsService;
  readonly resolveSessionProfileId: SessionProfileIdLookup;
}) => {
  // Owns background deliveries. Closing the scope interrupts them and waits.
  const deliveriesScope = Scope.makeUnsafe();
  const deliveries = Effect.runSync(Scope.provide(FiberSet.make<void>(), deliveriesScope));
  let closing = false;
  const supervise = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (closing)
          return yield* new HostOperationError({
            operation: "message-delivery.admit",
            message: "The host is shutting down. Reopen the application before submitting work.",
          });
        const worker = yield* Effect.forkIn(work, deliveriesScope, { uninterruptible: false });
        return yield* restore(Fiber.join(worker));
      }),
    );
  const runBackground = (
    effect: Effect.Effect<void, import("../../../effect/host-errors").HostError>,
    operation = "agent-message-delivery.deliver",
  ) => {
    Effect.runSync(
      FiberSet.run(
        deliveries,
        effect.pipe(
          Effect.catchCause((cause) =>
            onBackgroundFailure(
              new HostOperationError({
                operation,
                message: `${operation} stopped unexpectedly: ${causeMessage(cause)}`,
                cause,
              }),
            ),
          ),
        ),
      ),
    );
  };
  const publish = createLiveSessionPublisher(eventBus);
  const moving = new Set<string>();
  const service = createAgentMessageDeliveryService({
    moving: (key) => moving.has(key),
    ...dependencies,
    runOperation: (target, work, submissionId) =>
      commands().runMessageOperation(target, work, submissionId),
    commitQueueResume: (commit) => commands().commitQueueResume(commit),
    prepareQueueResume: (content) => commands().prepareQueueResume(content),
    runQueueMaintenance: (target, work) =>
      commands().queueOwnership.runQueueMaintenance(target, work),
    submissionFingerprint: (input) =>
      createHash("sha256")
        .update(JSON.stringify(agentMessageSubmitInputSchema.parse(input)))
        .digest("hex"),
    steeringAvailability: (kind, ref) =>
      Effect.gen(function* () {
        const profileId = ref && (yield* resolveSessionProfileId(ref));
        const [descriptor, status] = yield* Effect.all([
          resolveRuntimeDescriptor(runtimeDefinitions, kind),
          runtimeRegistry.status(resolveRuntimeProfileId(kind, profileId)),
        ]);
        return resolveRuntimeSteeringAvailability(descriptor, status?.version ?? null);
      }),
    // The live sequence belongs to the runner, so a queue update carries none. Its revision
    // orders it, and each snapshot that the server publishes carries the current queues.
    publish,
    isClosing: () => closing,
    runInBackground: runBackground,
    now: () => new Date().toISOString(),
  });
  return {
    ...service,
    holdForTransfer: (key: string) => moving.add(key),
    clearTransferHold: (key: string) => moving.delete(key),
    runBackground,
    submit: (...args: Parameters<typeof service.submit>) => supervise(service.submit(...args)),
    manage: (input: Parameters<typeof service.manage>[0]) => supervise(service.manage(input)),
    /** Stops background deliveries before the runtimes that they send to stop. */
    shutdown: (stoppingRunnerId?: string | null) =>
      service.pauseInterruptedTurns(stoppingRunnerId).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            closing = true;
            return Scope.close(deliveriesScope, Exit.void);
          }),
        ),
      ),
  };
};

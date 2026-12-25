import { Effect, Exit, Scope } from "effect";
import { createGeneratedImageWorkers } from "../../adapters/attachments/generated-image-worker-client";
import { toHostOperationError } from "../../effect/host-errors";
import { createNodeServerCore, type NodeServerCore } from "./server/create-node-server-core";
import { createNodeMachinePorts } from "./runner/node-machine-ports";
import { createNodeCommandTools, createNodeHostEnvironment } from "./shared/node-host-environment";
import { toHostStorageStartupError } from "./shared/host-startup-storage-error";
import { createNodeRunnerStore } from "./runner/runner-store-composition";
import { defaultLifecycleLogger } from "./shared/node-host-lifecycle-logger";
import type {
  CreateNodeHostCommandRouterInput,
  EffectNodeHostCommandRouter,
} from "./node-host-command-router-types";
import { createNodeSharedStorage } from "./server/node-shared-storage";
import { createTaskWorkflowVersionCache } from "../../application/tasks/task-workflows";
import { openEmbeddedRunnerLink } from "./shared/embedded-runner-link";
import { createNodeRunner, type NodeRunnerCore } from "./runner/create-node-runner-core";
import { lateBound } from "./shared/late-bound";

/**
 * Opens one startup resource in the startup scope. A failed host start closes the open resources
 * from the last to the first. After a start, the host shutdown closes them, so the scope does not.
 * With `interruptible`, an interrupt can stop the open, as before the scope.
 */
const acquireForStartup = <A, E, R>(
  acquire: Effect.Effect<A, E, R>,
  release: (resource: A) => Effect.Effect<unknown>,
  options?: { readonly interruptible: true },
) =>
  Effect.acquireRelease(
    acquire,
    (resource, exit) => (Exit.isFailure(exit) ? release(resource) : Effect.void),
    options,
  );

export const createNodeEffectHostCommandRouter = (input: CreateNodeHostCommandRouterInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const imageWorkers = yield* acquireForStartup(
        createGeneratedImageWorkers(input.onBackgroundFailure),
        (workers) => workers.shutdown.pipe(Effect.orDie),
      );
      // The login shell probe runs in this scope while the rest of the host starts.
      const environmentScope = yield* acquireForStartup(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const environment = yield* createNodeHostEnvironment(input, environmentScope).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "host.create-router")),
      );
      const machine = yield* createNodeMachinePorts(input, environment, imageWorkers).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "host.create-router")),
      );
      const { configDir, readEnv, startupEnv } = environment;
      const clientVersion = input.clientVersion ?? startupEnv.npm_package_version ?? "0.0.0";
      // The machine adapters belong to the runner. The server gets its own command runner and
      // tool discovery, so the cores share no service instance.
      const storage = yield* acquireForStartup(
        createNodeSharedStorage(
          { ...environment, ...createNodeCommandTools(input, readEnv) },
          input.taskWorkflows ?? createTaskWorkflowVersionCache(),
          input.onHostDatabaseImport,
        ),
        (opened) => opened.taskDatabase.dispose().pipe(Effect.orDie),
        { interruptible: true },
      );
      // The runner store gives the embedded runner its own ID. The runner closes it in its last
      // stop phase, and the image workers in an earlier one.
      const runnerStore = yield* acquireForStartup(
        Effect.sync(() => createNodeRunnerStore(configDir.root)),
        (store) => store.manager.dispose().pipe(Effect.orDie),
      );
      const runnerId = yield* runnerStore.manager
        .runnerId()
        .pipe(Effect.mapError(toHostStorageStartupError));
      // The server and the embedded runner talk only through the runner link. The link reads each
      // core at each request, so it opens before the cores.
      const runnerCore = lateBound<NodeRunnerCore>(
        "The runner core is not ready for runner link requests.",
      );
      const serverCore = lateBound<NodeServerCore>(
        "The server core is not ready for runner link requests.",
      );
      const link = yield* acquireForStartup(
        Effect.tryPromise({
          try: () =>
            openEmbeddedRunnerLink({
              runnerId,
              appVersion: clientVersion,
              runnerSide: () => runnerCore.get().responder,
              serverSide: () => serverCore.get().side,
              // The link reports outside an Effect, so the report runs on its own fiber.
              reportFailure: (cause) => {
                Effect.runFork(
                  input.onBackgroundFailure(toHostOperationError(cause, "host.runner-link")),
                );
              },
            }),
          catch: (cause) => toHostOperationError(cause, "host.runner-link"),
        }),
        (opened) => Effect.sync(() => opened.close()),
        { interruptible: true },
      );
      // The runner core owns the machine adapters. The server gets remote ports of the same types,
      // so its use cases reach the machine only through runner operations.
      const runner = runnerCore.bind(
        yield* acquireForStartup(
          Effect.try({
            try: () =>
              createNodeRunner(link.runnerEnd, {
                runnerId,
                hostInstanceId: storage.hostInstanceId,
                clientVersion,
                environment,
                machine,
                store: runnerStore,
                imageWorkers,
                lifecycleLogger: input.lifecycleLogger ?? defaultLifecycleLogger,
                mcpBridge: {
                  discoveryMode: input.mcpBridgeDiscoveryMode,
                  configured: input.mcpHostBridge,
                },
                runtimeStarter: input.runtimeStarter,
                reportFailure: input.onBackgroundFailure,
              }),
            catch: (cause) => toHostOperationError(cause, "host.create-router"),
          }),
          (built) => built.dispose(),
        ),
      );
      // The server builds its own ports and reaches the runner only through the link.
      const server = serverCore.bind(yield* createNodeServerCore(input, storage, link.serverEnd));
      // The server shutdown calls the stop phases of the runner, so the link closes last.
      // The host stops once: a later dispose gets the result of the first one.
      const dispose = yield* Effect.cached(
        // A probe that still runs ends first, so no shutdown step waits for the login shell.
        Scope.close(environmentScope, Exit.void).pipe(
          Effect.andThen(server.dispose()),
          Effect.ensuring(
            Effect.sync(() => {
              link.close();
              // No host event arrives after the link closed.
              server.closeHostEvents();
            }),
          ),
        ),
      );
      // The transports attach terminal streams and browser clients to the runner directly.
      const host: EffectNodeHostCommandRouter = Object.assign(server, {
        dispose: () => dispose,
        terminalService: runner.terminalService,
        browserService: runner.browserService,
        // The transports read the staged and queued files of the embedded runner directly.
        localAttachments: machine.localAttachments,
        localAttachmentService: runner.localAttachmentService,
      });
      return host;
    }),
  );

import { existsInRoot } from "./shared/service-directories";
import { acquireForStartup } from "./shared/startup-resource";
import { videoCapabilities } from "../../infrastructure/browser-video";
import { RUNNER_CAPABILITIES } from "@openducktor/contracts/runner-link";
import type { RunnerConnection } from "../../ports/runner-registry-port";
import type { RunnerLinkServerSide } from "../../ports/runner-link-channel-port";
import { createSqliteJournalStore } from "../../adapters/sqlite/runner-store/sqlite-journal-store";
import { createRunnerSessionJournal } from "../../infrastructure/runner-link/runner-session-journal";
import { Effect } from "effect";
import { createGeneratedImageWorkers } from "../../adapters/attachments/generated-image-worker-client";
import { toHostOperationError } from "../../effect/host-errors";
import { createRemoteRunnerLifecycle } from "../../adapters/runner-link/server-side/remote-runner-lifecycle";
import { createNodeServer } from "./create-node-server";
import { createNodeMachinePorts } from "./runner/node-machine-ports";
import { createNodeCommandTools, createNodeHostEnvironment } from "./shared/node-host-environment";
import { toHostStorageStartupError } from "./shared/host-startup-storage-error";
import { createNodeRunnerStore, initializeRunnerProfiles } from "./runner/runner-store-composition";
import { defaultLifecycleLogger } from "./shared/node-host-lifecycle-logger";
import type { CreateNodeHostCommandRouterInput } from "./node-host-command-router-types";
import { createNodeSharedStorage } from "./server/node-shared-storage";
import { createTaskWorkflowVersionCache } from "../../application/tasks/task-workflows";
import { openEmbeddedRunnerLink } from "./shared/embedded-runner-link";
import { createNodeRunner, type NodeRunnerCore } from "./runner/create-node-runner-core";
import { lateBound } from "./shared/late-bound";

export const createNodeEffectHostCommandRouter = (input: CreateNodeHostCommandRouterInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const imageWorkers = yield* acquireForStartup(
        createGeneratedImageWorkers(input.onBackgroundFailure),
        (workers) => workers.shutdown.pipe(Effect.orDie),
      );
      const environment = yield* createNodeHostEnvironment(input).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "host.create-router")),
      );
      const { configDir, readEnv, startupEnv } = environment;
      const clientVersion = input.clientVersion ?? startupEnv.npm_package_version ?? "0.0.0";
      const machine = yield* createNodeMachinePorts(
        input,
        environment,
        clientVersion,
        imageWorkers,
      ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "host.create-router")));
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
      const registered = (yield* storage.registrations.list()).find(
        (row) => row.kind === "embedded",
      );
      if (registered && !(yield* existsInRoot(configDir.root, "runner.sqlite")))
        return yield* toHostStorageStartupError(
          new Error(`Restore runner.sqlite for embedded runner ${registered.runnerId}.`),
        );
      const runnerId = yield* runnerStore.manager
        .runnerId()
        .pipe(Effect.mapError(toHostStorageStartupError));
      if (!registered) yield* initializeRunnerProfiles(runnerStore, machine, environment);
      // The server and the embedded runner talk only through the runner link. The link reads each
      // core at each request, so it opens before the cores.
      const runnerCore = lateBound<NodeRunnerCore>(
        "The runner core is not ready for runner link requests.",
      );
      let reportRecoveryFault: ((cause: Error) => void) | undefined;
      const { serverId } = storage;
      const readCommitted = () => storage.journal.applied(runnerId);
      const recovery = {
        admission: { runnerId, serverId, appliedCursor: yield* readCommitted() },
        durable: createRunnerSessionJournal(createSqliteJournalStore(runnerStore.manager)),
        readCommitted,
        onRecoveryFault: (cause: Error) => reportRecoveryFault?.(cause),
      };
      const serverSide = lateBound<RunnerLinkServerSide>(
        "The server core is not ready for runner link requests.",
      );
      const link = yield* acquireForStartup(
        Effect.tryPromise({
          try: () =>
            openEmbeddedRunnerLink({
              runnerId,
              appVersion: clientVersion,
              runnerSide: () => runnerCore.get().responder,
              recovery,
              serverSide: () => serverSide.get(),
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
                runtimeProfileSource: input.runtimeProfileSource,
                reportFailure: input.onBackgroundFailure,
              }),
            catch: (cause) => toHostOperationError(cause, "host.create-router"),
          }),
          (built) => built.dispose(),
        ),
      );
      // The server builds its own ports and reaches the runner only through the link.
      const embedded: RunnerConnection = {
        authority: { runnerId, kind: "embedded" },
        instanceId: storage.hostInstanceId,
        capabilities: [...RUNNER_CAPABILITIES, ...videoCapabilities()],
        link: link.serverEnd,
        close: link.close,
        advanceCommitted: link.advanceCommitted,
      };
      const server = yield* createNodeServer(input, storage, embedded);
      const side = server.createSide(embedded, input.onBackgroundFailure);
      serverSide.bind(side.side);
      yield* server.runners.attach(embedded, {
        platform: process.platform,
        appVersion: clientVersion,
      });
      const stall = (cause: Error) =>
        server.runners.setStatus(embedded, "recovering", cause.message);
      reportRecoveryFault = (cause) => {
        Effect.runFork(
          stall(cause).pipe(
            Effect.catch((error) =>
              input.onBackgroundFailure(toHostOperationError(error, "runner.recovery")),
            ),
          ),
        );
      };
      // A journal fault keeps the server data readable. The registry refuses runner work until a
      // restart replays every fact. A pending fact can need the native history of its session, so
      // the runtimes start before the replay.
      const replayed = yield* Effect.result(
        Effect.gen(function* () {
          const last = yield* link.runnerEnd.journal.lastCursor();
          if (last > (yield* readCommitted())) {
            yield* createRemoteRunnerLifecycle(link.serverEnd.runner).start();
            yield* runner.awaitRuntimeStartup();
          }
          yield* Effect.tryPromise({
            try: link.startJournal,
            catch: (cause) => toHostOperationError(cause, "journal.attach"),
          });
          yield* link.serverEnd.awaitJournalApplied(yield* link.runnerEnd.journal.lastCursor());
        }),
      );
      if (replayed._tag === "Failure") yield* stall(replayed.failure);
      else yield* server.runners.setStatus(embedded, "online");
      // The server shutdown calls the stop phases of the runner, so the link closes last.
      // The host stops once: a later dispose gets the result of the first one.
      const dispose = yield* Effect.cached(
        server.dispose().pipe(
          Effect.ensuring(
            Effect.sync(() => {
              link.close();
              // No host event arrives after the link closed.
              side.closeHostEvents();
              server.runners.close();
            }),
          ),
        ),
      );
      const { createSide: _createSide, runners: _runners, ...services } = server;
      return { ...services, dispose: () => dispose, browserService: runner.browserService };
    }),
  );

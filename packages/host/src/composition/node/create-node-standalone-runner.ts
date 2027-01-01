import { createLocalAttachmentAdapter } from "../../adapters/attachments/local-attachment-adapter";
import { randomUUID } from "node:crypto";
import { checkRunnerDirectory } from "./shared/service-directories";
import { HOST_CHANNEL_SILENCE_LIMIT_MS } from "@openducktor/contracts";
import { Effect, Exit, Fiber, Scope } from "effect";
import { createGeneratedImageWorkers } from "../../adapters/attachments/generated-image-worker-client";
import { createSqliteJournalStore } from "../../adapters/sqlite/runner-store/sqlite-journal-store";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { createRunnerSessionJournal } from "../../infrastructure/runner-link/runner-session-journal";
import type { RunnerConnectorPort } from "../../ports/runner-connector-port";
import type { CreateNodeHostCommandRouterInput } from "./node-host-command-router-types";
import { createNodeRunner } from "./runner/create-node-runner-core";
import {
  createNodeMachinePorts,
  type CreateNodeHostDefaultPortsInput,
} from "./runner/node-machine-ports";
import {
  openRunnerRegistration,
  type RunnerRegistrationOptions,
} from "./runner/runner-registration";
import { createNodeRunnerStore, initializeRunnerProfiles } from "./runner/runner-store-composition";
import { createStandaloneLink } from "./runner/standalone-link";
import { createNodeHostEnvironment } from "./shared/node-host-environment";
import { defaultLifecycleLogger } from "./shared/node-host-lifecycle-logger";
import { acquireForStartup } from "./shared/startup-resource";

type StandaloneRunnerInput = CreateNodeHostDefaultPortsInput &
  Pick<
    CreateNodeHostCommandRouterInput,
    | "clientVersion"
    | "lifecycleLogger"
    | "mcpBridgeDiscoveryMode"
    | "mcpHostBridge"
    | "runtimeStarter"
    | "onBackgroundFailure"
  > &
  RunnerRegistrationOptions & {
    connector: RunnerConnectorPort;
    status(message: string): void;
  };

export const createNodeStandaloneRunner = (input: StandaloneRunnerInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environment = yield* createNodeHostEnvironment(input);
      const root = environment.configDir.root;
      yield* checkRunnerDirectory(root);
      const store = yield* acquireForStartup(
        Effect.sync(() => createNodeRunnerStore(root)),
        (opened) => opened.manager.dispose().pipe(Effect.orDie),
      );
      const clientVersion =
        input.clientVersion ?? environment.startupEnv.npm_package_version ?? "0.0.0";
      // A second process with the same credential would keep replacing the active link.
      const profile = yield* acquireForStartup(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const registration = yield* Scope.provide(
        openRunnerRegistration(root, store.manager, clientVersion, input.connector, input),
        profile,
      );
      const { runnerId, headless } = registration;
      const instanceId = randomUUID();
      const imageWorkers = yield* acquireForStartup(
        createGeneratedImageWorkers(input.onBackgroundFailure),
        (workers) => workers.shutdown.pipe(Effect.orDie),
      );
      const machine = yield* createNodeMachinePorts(
        {
          ...input,
          localAttachments: input.localAttachments ?? createLocalAttachmentAdapter(root, runnerId),
        },
        environment,
        clientVersion,
        imageWorkers,
      );
      yield* initializeRunnerProfiles(store, machine, environment);
      const durable = createRunnerSessionJournal(createSqliteJournalStore(store.manager));
      const network = createStandaloneLink({
        browserVideo: !!machine.browserVideo,
        connector: input.connector,
        registration,
        instanceId,
        appVersion: clientVersion,
        durable,
        status: input.status,
        report: input.onBackgroundFailure,
      });
      const runner = yield* Effect.try({
        try: () =>
          createNodeRunner(network.link, {
            runnerId,
            hostInstanceId: instanceId,
            clientVersion,
            environment,
            machine,
            store,
            imageWorkers,
            secrets: headless,
            lifecycleLogger: input.lifecycleLogger ?? defaultLifecycleLogger,
            mcpBridge: {
              discoveryMode: input.mcpBridgeDiscoveryMode,
              configured: input.mcpHostBridge,
            },
            runtimeStarter: input.runtimeStarter,
            reportFailure: input.onBackgroundFailure,
          }),
        catch: (cause) => toHostOperationError(cause, "runner.create"),
      });
      const connection = yield* Effect.forkDetach(network.run(runner));
      const stop = Effect.gen(function* () {
        const report = yield* runner.stop();
        const last = yield* durable.journal.seal();
        yield* durable.awaitDrain(last).pipe(Effect.timeoutOption(HOST_CHANNEL_SILENCE_LIMIT_MS));
        if (report.failedSteps.length || report.loggingFailure)
          return yield* new HostOperationError({
            operation: "runner.shutdown",
            message: [...report.failedSteps, report.loggingFailure].filter(Boolean).join(". "),
          });
      });
      const dispose = yield* Effect.cached(
        Effect.uninterruptible(
          stop.pipe(
            Effect.ensuring(Fiber.interrupt(connection)),
            Effect.ensuring(store.manager.dispose().pipe(Effect.orDie)),
            Effect.ensuring(Scope.close(profile, Exit.void)),
          ),
        ),
      );
      return { runnerId, stopped: Fiber.join(connection), dispose: () => dispose };
    }),
  );

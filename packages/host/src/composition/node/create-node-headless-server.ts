import { Effect } from "effect";
import { createTaskWorkflowVersionCache } from "../../application/tasks/task-workflows";
import { toHostOperationError } from "../../effect/host-errors";
import {
  createNodeCommandTools,
  createNodeHostEnvironment,
  type CreateNodeHostEnvironmentInput,
} from "./shared/node-host-environment";
import { acquireForStartup } from "./shared/startup-resource";
import { createNodeSharedStorage } from "./server/node-shared-storage";
import { createNodeServer } from "./create-node-server";
import type { NodeServerCoreInput } from "./server/node-server-core-types";

/** Serve saved data and client requests without opening any machine services. */
export const createNodeHeadlessServer = (
  input: NodeServerCoreInput &
    CreateNodeHostEnvironmentInput & { secretKeyFile?: string | undefined },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environment = yield* createNodeHostEnvironment(input);
      const storage = yield* acquireForStartup(
        createNodeSharedStorage(
          { ...environment, ...createNodeCommandTools(input, environment.readEnv) },
          createTaskWorkflowVersionCache(),
          undefined,
          true,
          input.secretKeyFile,
        ),
        (opened) => opened.taskDatabase.dispose().pipe(Effect.orDie),
        { interruptible: true },
      );
      const server = yield* createNodeServer(input, storage);
      const dispose = yield* Effect.cached(
        server.dispose().pipe(Effect.ensuring(Effect.sync(server.runners.close))),
      );
      return { ...server, dispose: () => dispose };
    }),
  ).pipe(Effect.mapError((cause) => toHostOperationError(cause, "server.create")));

import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createLocalServer } from "../../infrastructure/local-ipc/local-server";
import type {
  LocalReply,
  ServerOwnerCommand,
} from "../../infrastructure/local-ipc/server-requests";
import {
  createOperationGuard,
  isOperationGuardHeld,
} from "../../infrastructure/local-ipc/operation-guard";
import type { RunnerConnection } from "../../ports/runner-registry-port";
import type { NodeServerCoreInput } from "./server/node-server-core-types";
import { createNodeServerCore } from "./server/create-node-server-core";
import type { NodeServerStorage } from "./server/node-shared-storage";
import { createRunnerNetwork, type LocalPairing } from "./runner-network";
import { acquireForStartup } from "./shared/startup-resource";

/** Start the local owner channel and attach the server to the network transport. */
export const createNodeServer = (
  input: NodeServerCoreInput,
  storage: NodeServerStorage,
  embedded?: RunnerConnection,
) =>
  Effect.gen(function* () {
    const { configDir, hostInstanceId, registrations, journal, serverId } = storage;
    const peers = createLocalServer(configDir.root, hostInstanceId, input.onBackgroundFailure);
    const { server, change, recover, work } = yield* createNodeServerCore(
      input,
      storage,
      {
        notify: peers.notify,
        work: peers.work,
        tryGuard: createOperationGuard(configDir.root),
        isGuardHeld: (key) => isOperationGuardHeld(configDir.root, key),
      },
      embedded,
    );
    const { runners } = server;
    let pairing: LocalPairing | undefined;
    const command = (request: ServerOwnerCommand): Effect.Effect<LocalReply, Error> =>
      Effect.gen(function* () {
        if (request.type === "token-create")
          return {
            type: "issued",
            issued: yield* runners.api.issueToken(request.targetRunnerId),
          } as const;
        if (request.type === "token-revoke") {
          yield* runners.api.revokeToken(request.tokenId);
          return { type: "done" } as const;
        }
        const disabled = () =>
          new HostValidationError({
            field: "pairing",
            message: "Turn on remote control for this server first.",
          });
        if (!pairing) return yield* disabled();
        if (request.type === "stop-pairing") {
          yield* pairing.stopPairing();
          return { type: "done" } as const;
        }
        const state = yield* pairing.startPairing();
        if (!state.pairing || !state.configuration) return yield* disabled();
        return {
          type: "pairing",
          serverUrl: state.configuration.publicEndpoint,
          ...state.pairing,
        } as const;
      });

    const runnerNetwork = createRunnerNetwork({
      serverId,
      runners,
      store: registrations,
      journal,
      pairing: (value) => {
        pairing = value;
      },
      createSide: server.createSide,
      recover,
    });
    yield* acquireForStartup(peers.start({ command, change, work }), peers.stop);
    return {
      ...server,
      runnerNetwork,
      dispose: () => peers.stop().pipe(Effect.andThen(server.dispose())),
    };
  });

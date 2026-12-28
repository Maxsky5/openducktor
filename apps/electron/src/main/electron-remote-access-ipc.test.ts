import { expect, test } from "bun:test";
import type { RemoteAccessState } from "@openducktor/contracts";
import { Effect, Stream } from "effect";
import { RemoteAccessError, type RemoteAccessOperator } from "@openducktor/remote-host";
import { createRemoteAccessIpcHandler } from "./electron-remote-access-ipc";

test("Electron operator IPC keeps the next action when network reads or client revocation fail", async () => {
  const state: RemoteAccessState = {
    status: "disabled",
    configuration: null,
    pairing: null,
    clients: [],
    connectedClients: 0,
  };
  const controller: RemoteAccessOperator = {
    readState: () => Effect.succeed(state),
    readNetworks: () => Effect.succeed([{ name: "wifi", address: "192.168.1.9" }]),
    states: Stream.empty,
    enable: () => Effect.succeed(state),
    revokeClient: () => Effect.succeed(state),
    disable: () => Effect.succeed(state),
    startPairing: () => Effect.succeed(state),
    stopPairing: () => Effect.succeed(state),
    restore: () => Effect.void,
  };
  const handle = createRemoteAccessIpcHandler(controller, () => false);
  expect(await handle({ action: "networks" })).toEqual([{ name: "wifi", address: "192.168.1.9" }]);
  controller.readNetworks = () =>
    Effect.fail(
      new RemoteAccessError({
        failure: {
          code: "unavailable",
          message: "Could not read networks.",
          nextAction: "Check the network connection, then refresh.",
        },
      }),
    );
  const failure = await handle({ action: "networks" }).catch((cause: unknown) => cause);
  expect(failure).toEqual(
    new Error("Could not read networks. Check the network connection, then refresh."),
  );
  controller.revokeClient = () =>
    Effect.fail(
      new RemoteAccessError({
        failure: {
          code: "authorization_storage_failed",
          message: "Could not remove saved access.",
          nextAction: "Check the host directory permissions, then retry.",
        },
      }),
    );
  const revokeFailure = await handle({
    action: "revoke",
    clientId: "10000000-0000-4000-8000-000000000001",
  }).catch((cause: unknown) => cause);
  expect(revokeFailure).toMatchObject({
    message: "Could not remove saved access. Check the host directory permissions, then retry.",
  });
});

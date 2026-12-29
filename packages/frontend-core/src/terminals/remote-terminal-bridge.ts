import type { RunnersListResult } from "@openducktor/contracts";
import { newerRunnerList } from "../connection/runner-changes";
import type { RemoteHostConnection } from "../recovery/remote-host-connection";
import type { TerminalBridge } from "./terminal-bridge";

/**
 * The terminal transport of a remote host. Each connection opens a terminal socket after admission.
 * Selected terminal owners join recovery through `subscribeRecovery`.
 */
export const createRemoteTerminalBridge = (host: RemoteHostConnection): TerminalBridge => ({
  subscribeRecovery: (recover) =>
    host.subscribeRecovery(async (signal) => {
      let stop: (() => void) | undefined;
      try {
        await recover(signal, async (accept) => {
          let latest: RunnersListResult | undefined;
          const apply = (next: RunnersListResult) => {
            latest = newerRunnerList(latest, next);
            accept(latest);
          };
          // A terminal can lose its owner while the client waits for replay.
          stop = host.remote.subscribeHostEvents((event) => {
            if (event.channel === "openducktor://runners-changed") apply(event.payload);
          });
          apply(await host.client.runnersList());
        });
      } finally {
        stop?.();
      }
    }),
  connect: async (onFrame, onState, onFailure) => {
    const abort = new AbortController();
    await host.waitForAdmission();
    // The failure goes first: the disconnected state ends the connection, and the controller
    // then ignores a later failure of it.
    const socket = await host.remote.connectTerminal(abort.signal, onFrame, (failure) => {
      if (failure) onFailure({ code: "protocol_error", message: failure.message });
      onState("disconnected");
    });
    onState("connected");
    return {
      send: socket.send,
      close: () => {
        abort.abort();
        socket.close();
      },
    };
  },
});

import { Effect } from "effect";
import type { CodexAppServerChildTransport } from "./codex-app-server-transport-types";

/** Every Codex child must complete this handshake before it accepts another request. */
export const initializeCodexAppServer = (
  transport: Pick<CodexAppServerChildTransport, "notify" | "request">,
  clientVersion: string,
) =>
  Effect.gen(function* () {
    yield* transport.request({
      method: "initialize",
      params: {
        clientInfo: { name: "openducktor", title: "OpenDucktor", version: clientVersion },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          optOutNotificationMethods: [],
        },
      },
    });
    yield* transport.notify({ method: "initialized" });
  });

import { createTerminalClientSession, type TerminalService } from "@openducktor/host";
import { Effect } from "effect";
import type { RemoteHostServices } from "../remote-work-interface";

export const testRunnerServices = (
  terminalService?: TerminalService,
): Pick<
  RemoteHostServices,
  "runnerNetwork" | "openTerminalSession" | "previewAttachment" | "streamMedia" | "streamRunner"
> => ({
  runnerNetwork: {
    serverId: "20000000-0000-4000-8000-000000000002",
    listen: () => ({
      close() {},
      admit: () => Effect.die("Unexpected runner admission."),
      redeem: () => Effect.die("Unexpected runner registration."),
    }),
  },
  previewAttachment: () => Effect.die("Unexpected attachment preview."),
  streamRunner: () => Effect.die("Unexpected runner stream."),
  streamMedia: () => Effect.die("Unexpected media preview."),
  openTerminalSession: (send) =>
    terminalService
      ? createTerminalClientSession({ clientId: crypto.randomUUID(), terminalService, send })
      : {
          handle: () => Effect.die("Unexpected terminal message."),
          close: () => Effect.void,
        },
});

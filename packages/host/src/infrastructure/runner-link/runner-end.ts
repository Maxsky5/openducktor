import { encodeHostChannelFrame } from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  RunnerLinkRequester,
  RunnerLinkResponder,
} from "../../ports/runner-link-channel-port";
import type { ServerLinkPort } from "../../ports/server-request-port";
import type { LinkTransportEnd } from "./in-memory-link-transport";
import { connectRunnerLink } from "./runner-link-handshake";
import { createRunnerSessionJournal } from "./runner-session-journal";

/**
 * Opens the runner end of a runner link on `transport`, and resolves when the server welcomed the
 * runner. The runner sends its host events and the session facts of its journal. The responder is
 * read at each request, so the runner core can bind it after the link opens.
 */
export const openRunnerLinkEnd = async (
  transport: LinkTransportEnd,
  runner: { runnerId: string; appVersion: string },
  /** Runs the runner operations and the relayed client commands of the server. */
  runnerSide: () => RunnerLinkResponder,
  reportFailure: (cause: unknown) => void,
): Promise<Omit<ServerLinkPort, "server"> & { requester: RunnerLinkRequester; close(): void }> => {
  const linkEnd = await connectRunnerLink({
    transport,
    ...runner,
    responder: {
      invoke: (command, args, signal, emit) => runnerSide().invoke(command, args, signal, emit),
      isCancellable: (command) => runnerSide().isCancellable(command),
    },
    reportFailure,
  });
  const journal = createRunnerSessionJournal({
    sendFrame: linkEnd.sendFrame,
    log: (message) => reportFailure(new Error(message)),
  });
  // The publications that are in the open batch. A batch frame goes out only for the first start
  // and the last end, so overlapping batches make one batch.
  let openBatches = 0;
  const sendBatchBoundary = (boundary: "start" | "end") =>
    linkEnd.sendFrame(encodeHostChannelFrame({ type: "host_event_batch", boundary }));
  return {
    requester: linkEnd,
    publishHostEvent: (envelope) => {
      linkEnd.sendFrame(encodeHostChannelFrame({ type: "host_event" }, JSON.stringify(envelope)));
    },
    // The end goes out also when the publication fails or stops.
    batchHostEvents: (publication) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          openBatches += 1;
          if (openBatches === 1) sendBatchBoundary("start");
        }),
        () => publication,
        () =>
          Effect.sync(() => {
            openBatches -= 1;
            if (openBatches === 0) sendBatchBoundary("end");
          }),
      ),
    journal,
    close: () => linkEnd.close(new Error("The host closed the runner link.")),
  };
};

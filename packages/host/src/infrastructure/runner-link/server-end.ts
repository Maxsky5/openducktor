import { hostEventEnvelopeSchema } from "@openducktor/contracts";
import { decodeChannelBody, parseChannelJson } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import type {
  RunnerLinkRequester,
  RunnerLinkServerSide,
} from "../../ports/runner-link-channel-port";
import type { RunnerLinkPort } from "../../ports/runner-port";
import type { LinkTransportEnd } from "./in-memory-link-transport";
import { acceptRunnerLink } from "./runner-link-handshake";
import { createServerSessionJournal } from "./server-session-journal";

/**
 * Opens the server end of a runner link on `transport`, and resolves when the server welcomed the
 * runner. The server reads the host events and applies the session facts of the runner. The
 * handlers are read at each request, so the server core can bind them after the link opens.
 */
export const openServerLinkEnd = async (
  transport: LinkTransportEnd,
  serverSide: () => RunnerLinkServerSide,
  reportFailure: (cause: unknown) => void,
): Promise<
  Pick<RunnerLinkPort, "awaitJournalApplied"> & {
    /** The runner that the server welcomed on the link. */
    runnerId: string;
    capabilities: ReadonlySet<string>;
    requester: RunnerLinkRequester;
    close(): void;
  }
> => {
  const accepted = acceptRunnerLink({
    transport,
    responder: {
      invoke: (command, args, signal, emit) =>
        serverSide().responder.invoke(command, args, signal, emit),
      isCancellable: (command) => serverSide().responder.isCancellable(command),
    },
    reportFailure,
    onHostEvent: (body) => {
      const read = readWire(
        hostEventEnvelopeSchema,
        parseChannelJson(decodeChannelBody(body), "host event"),
      );
      // The server skips an event of a newer runner that this build cannot read.
      if (read.status === "read") serverSide().onHostEvent(read.data);
      else if (read.status === "invalid") reportFailure(read.error);
    },
    onHostEventBatch: (boundary) => serverSide().onHostEventBatch(boundary),
    // A frame arrives in a later turn, after the journal exists.
    onJournalFrame: (frame) => journal.receive(frame),
  });
  const journal = createServerSessionJournal({
    apply: (fact) => serverSide().applySessionFact(fact),
    reportFailure,
    closeLink: (cause) => accepted.end.close(cause),
  });
  // The server knows the runner by the ID of its `runner.hello`.
  const runnerId = await accepted.welcomed;
  return {
    runnerId,
    requester: accepted.end,
    capabilities: accepted.capabilities,
    awaitJournalApplied: journal.awaitApplied,
    close: () => {
      journal.close();
      accepted.end.close(new Error("The host closed the runner link."));
    },
  };
};

import { createRunnerStreams } from "./runner-streams";
import { encodeHostChannelFrame, hostEventEnvelopeSchema } from "@openducktor/contracts";
import { decodeChannelBody, parseChannelJson } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import type { RunnerLinkServerSide } from "../../ports/runner-link-channel-port";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RunnerWelcome } from "@openducktor/contracts/runner-link";
import type { LinkTransportEnd } from "../../ports/link-transport-port";
import { acceptRunnerLink, type LinkHello, type LinkAdmission } from "./runner-link-handshake";
import { createServerSessionJournal, type ServerSessionJournal } from "./server-session-journal";

/**
 * Opens the server end of a runner link on `transport`, and resolves when the server welcomed the
 * runner. The server reads the host events and applies the session facts of the runner. The
 * handlers are read at each request, so the server core can bind them after the link opens.
 */
export const openServerLinkEnd = async (
  transport: LinkTransportEnd,
  serverSide: () => RunnerLinkServerSide,
  reportFailure: (cause: unknown) => void,
  options?: {
    admission: LinkAdmission;
    readCommitted: () => Effect.Effect<number, HostError>;
    onClose?: (cause: unknown) => void;
    onRecoveryFault?: (cause: Error) => void;
  },
) => {
  let session:
    | { hello: LinkHello; welcome: RunnerWelcome; journal: ServerSessionJournal }
    | undefined;
  const streams = createRunnerStreams(transport, "server");
  const accepted = acceptRunnerLink({
    onStream: streams.receive,
    onDrain: streams.drain,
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
    admission: options?.admission,
    onWelcome: (hello, welcome) => {
      const durable = welcome.appliedCursor !== undefined;
      const journal = createServerSessionJournal({
        apply: (fact, cursor) => serverSide().applySessionFact(fact, cursor),
        reportFailure,
        closeLink: options?.onRecoveryFault ?? ((cause) => accepted.end.close(cause)),
        initialCursor: welcome.appliedCursor ?? 0,
        readCommitted: durable ? options?.readCommitted : undefined,
        ...(durable && {
          acknowledge: (cursor: number) =>
            accepted.end.sendFrame(encodeHostChannelFrame({ type: "journal_ack", cursor })),
        }),
      });
      session = { hello, welcome, journal };
    },
    onJournalFrame: (frame) => session?.journal.receive(frame),
    onJournalFault: (message) => session?.journal.fail(new Error(message)),
    onClose: (cause) => {
      streams.close();
      session?.journal.close();
      options?.onClose?.(cause);
    },
  });
  const runnerId = await accepted.welcomed;
  if (!session) throw new Error("Missing runner handshake.");
  const { hello, welcome, journal } = session;
  return {
    runnerId,
    hello,
    welcome,
    requester: accepted.end,
    expectStream: streams.expect,
    awaitJournalApplied: journal.awaitApplied,
    advanceCommitted: journal.advance,
    failJournal: journal.fail,
    close: () => {
      journal.close();
      accepted.end.close(new Error("The host closed the runner link."));
    },
  };
};

import { createRunnerStreams } from "./runner-streams";
import {
  RUNNER_STREAM_COMMAND,
  RUNNER_DURABLE_JOURNAL,
  RUNNER_REPLAY_OPERATIONS,
  RUNNER_STREAMS,
  runnerStreamRequestSchema,
} from "@openducktor/contracts/runner-link";
import { readWire } from "@openducktor/contracts/wire-reader";
import { encodeHostChannelFrame, remoteFailure } from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage, type HostError } from "../../effect/host-errors";
import type {
  RunnerLinkRequester,
  RunnerLinkResponder,
} from "../../ports/runner-link-channel-port";
import type { ServerLinkPort } from "../../ports/server-request-port";
import type { LinkTransportEnd } from "../../ports/link-transport-port";
import { connectRunnerLink, refusal } from "./runner-link-handshake";
import { createStartupSessionJournal, type RunnerSessionJournal } from "./runner-session-journal";

/**
 * Opens the runner end of a runner link on `transport`, and resolves when the server welcomed the
 * runner. The runner sends its host events and the session facts of its journal. The responder is
 * read at each request, so the runner core can bind it after the link opens.
 */
export const openRunnerLinkEnd = async (
  transport: LinkTransportEnd,
  runner: {
    runnerId: string;
    appVersion: string;
    instanceId?: string;
    browserVideo?: boolean;
    platform?: string;
    serverId?: string;
  },
  /** Runs the runner operations and the relayed client commands of the server. */
  runnerSide: () => RunnerLinkResponder,
  reportFailure: (cause: unknown) => void,
  options?: {
    durable?: RunnerSessionJournal;
    sharedCursor?: () => Effect.Effect<number, HostError>;
    onClose?: (cause: unknown) => void;
    /** The server committed every fact that the journal held when the link opened. */
    onReplayed?: () => void;
    /** Takes a journal fault of a link that must stay open. Without it, the fault closes the link. */
    onJournalFault?: (cause: unknown) => void;
  },
) => {
  let sender: Effect.Success<ReturnType<RunnerSessionJournal["attach"]>> | undefined;
  const fail = (cause: unknown) => {
    if (options?.onJournalFault) return options.onJournalFault(cause);
    reportFailure(cause);
    // The clients of the server show the cause, so it goes out before the link closes.
    transport.send(encodeHostChannelFrame({ type: "journal_fault", message: errorMessage(cause) }));
    transport.close(cause);
  };

  const streams = createRunnerStreams(transport);
  let streamEnabled = false;
  let durable: RunnerSessionJournal | undefined;
  const linkEnd = await connectRunnerLink({
    onStream: streams.receive,
    onDrain: streams.drain,
    transport,
    ...runner,
    responder: {
      invoke: async (command, args, signal, emit, requestId) => {
        if (!durable && RUNNER_REPLAY_OPERATIONS.has(command))
          return refusal(
            remoteFailure(
              "function_unavailable",
              "The server did not negotiate durable session replay.",
              "Update the server before starting or resuming work.",
            ),
          );
        if (command !== RUNNER_STREAM_COMMAND)
          return runnerSide().invoke(command, args, signal, emit);
        const handler = runnerSide().stream;
        // SAFETY: the link decoded this record from a JSON request header.
        const read = readWire(runnerStreamRequestSchema, args as import("zod").JSONType);
        if (
          !streamEnabled ||
          !handler ||
          read.status !== "read" ||
          read.dropped ||
          read.data.runnerId !== runner.runnerId
        )
          return refusal(
            remoteFailure(
              "invalid_protocol",
              "Unrecognized runner stream request or owner.",
              "Check the runner and update both ends.",
            ),
          );
        let stream;
        try {
          stream = streams.accept(requestId, read.data);
        } catch (cause) {
          return refusal(
            remoteFailure(
              "transport_failure",
              String(cause),
              "Close an unused stream and try again.",
            ),
          );
        }
        const cancel = () => stream.reset("The runner stream was cancelled.");
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const reply = await handler(read.data.resource, stream, signal);
          if ("error" in reply) stream.discard();
          else stream.end();
          return reply;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
      isCancellable: (command) =>
        command === RUNNER_STREAM_COMMAND || runnerSide().isCancellable(command),
    },
    reportFailure,
    ...(options?.durable && {
      onJournalAck: (cursor: number) => {
        if (!sender) return fail(new Error("Cannot acknowledge an inactive journal."));
        Effect.runFork(
          sender.acknowledge(cursor).pipe(Effect.catch((cause) => Effect.sync(() => fail(cause)))),
        );
      },
    }),
    onClose: (cause) => {
      streams.close();
      sender?.close();
      options?.onClose?.(cause);
    },
  });
  streamEnabled = linkEnd.welcome.optionalCapabilities.includes(RUNNER_STREAMS);
  const { appliedCursor } = linkEnd.welcome;
  durable = linkEnd.welcome.optionalCapabilities.includes(RUNNER_DURABLE_JOURNAL)
    ? options?.durable
    : undefined;
  const startJournal = async () => {
    if (durable && appliedCursor !== undefined) {
      sender = await Effect.runPromise(
        durable.attach(
          {
            sendFrame: linkEnd.sendFrame,
            sharedCursor: options?.sharedCursor,
            replayed: options?.onReplayed,
            fail,
          },
          appliedCursor,
        ),
      ).catch((cause) => {
        fail(cause);
        throw cause;
      });
      if (transport.isClosed()) sender.close();
    } else options?.onReplayed?.();
  };
  const journal =
    durable?.journal ??
    createStartupSessionJournal(linkEnd.sendFrame, (message) => reportFailure(new Error(message)));
  // The publications that are in the open batch. A batch frame goes out only for the first start
  // and the last end, so overlapping batches make one batch.
  let openBatches = 0;
  const sendBatchBoundary = (boundary: "start" | "end") =>
    linkEnd.sendFrame(encodeHostChannelFrame({ type: "host_event_batch", boundary }));
  const connection: Omit<ServerLinkPort, "server" | "serverSupports"> & {
    requester: RunnerLinkRequester;
    close(): void;
  } = {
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
    close: () => {
      sender?.close();
      linkEnd.close(new Error("The host closed the runner link."));
    },
  };
  return { ...connection, welcome: linkEnd.welcome, startJournal };
};

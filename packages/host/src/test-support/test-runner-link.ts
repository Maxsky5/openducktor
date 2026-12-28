import type { HostCommandInputRecord } from "@openducktor/contracts";
import { RUNNER_OPERATIONS, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import {
  openEmbeddedRunnerLink,
  type EmbeddedRunnerLink,
} from "../composition/node/shared/embedded-runner-link";
import { createInMemoryLinkTransport } from "../infrastructure/runner-link/in-memory-link-transport";
import {
  acceptRunnerLink,
  connectRunnerLink,
} from "../infrastructure/runner-link/runner-link-handshake";
import type { RunnerLinkResponder, RunnerLinkServerSide } from "../ports/runner-link-channel-port";
import { TEST_RUNNER_ID } from "./runner-id";
import {
  ignoreSessionFacts,
  unservedRunnerOperations,
  unservedServerRequests,
} from "./runner-link-stubs";
import {
  operationResponder,
  refuseUnknownCommand,
  type OperationHandlers,
} from "../interface/runner-link/runner-link-operations";
import type { HostChannelReply } from "../ports/runner-link-channel-port";

/** The handlers of the runner end of a test link. The defaults refuse every call. */
type TestRunnerSide = {
  operations?: Partial<OperationHandlers<typeof RUNNER_OPERATIONS>>;
  /** Runs a client command that the server relays. */
  invokeCommand?(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
  ): Promise<HostChannelReply>;
};

/** The handlers of the server end of a test link. The defaults refuse requests and drop events. */
type TestServerSide = Partial<Omit<RunnerLinkServerSide, "responder">> & {
  requests?: Partial<OperationHandlers<typeof SERVER_REQUESTS>>;
};

export type TestRunnerLink = EmbeddedRunnerLink;

/**
 * Opens an embedded runner link whose ends run the given handlers. Each side is read at each
 * request, as in the host process.
 */
export const openTestRunnerLink = async ({
  runnerSide = () => ({}),
  serverSide = () => ({}),
  reportFailure = (cause) => {
    throw cause;
  },
}: {
  runnerSide?: () => TestRunnerSide;
  serverSide?: () => TestServerSide;
  reportFailure?(cause: unknown): void;
}): Promise<TestRunnerLink> =>
  openEmbeddedRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    reportFailure,
    runnerSide: () => {
      const { operations, invokeCommand } = runnerSide();
      return operationResponder(
        RUNNER_OPERATIONS,
        { ...unservedRunnerOperations(), ...operations },
        invokeCommand ?? (() => Promise.reject(new Error("The test relays no command."))),
      );
    },
    serverSide: () => {
      const { requests, ...side } = serverSide();
      return {
        onHostEvent: () => {},
        onHostEventBatch: () => {},
        applySessionFact: ignoreSessionFacts,
        ...side,
        responder: operationResponder(
          SERVER_REQUESTS,
          { ...unservedServerRequests(), ...requests },
          refuseUnknownCommand,
        ),
      };
    },
  });

/**
 * Opens the two transport ends of a runner link, without the operation mapping, and waits for the
 * welcome. The server end gets the frames of the runner in the given handlers.
 */
export const openTestLinkEnds = async ({
  serverResponder,
  runnerResponder,
  onHostEvent = () => {},
  onHostEventBatch = () => {},
  onJournalFrame = () => {},
}: {
  serverResponder: RunnerLinkResponder;
  runnerResponder: RunnerLinkResponder;
  onHostEvent?(body: Uint8Array): void;
  onHostEventBatch?(boundary: "start" | "end"): void;
  onJournalFrame?(frame: { cursor: number; body: Uint8Array }): void;
}) => {
  const [serverTransport, runnerTransport] = createInMemoryLinkTransport();
  const accepted = acceptRunnerLink({
    transport: serverTransport,
    responder: serverResponder,
    reportFailure: () => {},
    onHostEvent,
    onHostEventBatch,
    onJournalFrame,
  });
  const runner = await connectRunnerLink({
    transport: runnerTransport,
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    responder: runnerResponder,
    reportFailure: () => {},
  });
  await accepted.welcomed;
  return { server: accepted.end, runner };
};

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
  operationResponder,
  refuseUnknownCommand,
  type OperationHandlers,
} from "../interface/runner-link/runner-link-operations";
import type { HostChannelReply } from "../ports/runner-link-channel-port";

/** The handlers of the runner end of a test link. */
type TestRunnerSide = {
  operations: OperationHandlers<typeof RUNNER_OPERATIONS>;
  /** Runs a client command that the server relays. */
  invokeCommand(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
  ): Promise<HostChannelReply>;
};

/** The handlers of the server end of a test link. */
type TestServerSide = Omit<RunnerLinkServerSide, "responder"> & {
  requests: OperationHandlers<typeof SERVER_REQUESTS>;
};

export type TestRunnerLink = EmbeddedRunnerLink;

/**
 * Opens an embedded runner link whose ends run the given handlers. Each side is read at each
 * request, as in the host process.
 */
export const openTestRunnerLink = async ({
  runnerSide,
  serverSide,
  ...link
}: {
  runnerId: string;
  appVersion: string;
  runnerSide: () => TestRunnerSide;
  serverSide: () => TestServerSide;
  reportFailure(cause: unknown): void;
}): Promise<TestRunnerLink> =>
  openEmbeddedRunnerLink({
    ...link,
    runnerSide: () => {
      const side = runnerSide();
      return operationResponder(RUNNER_OPERATIONS, side.operations, (command, args, signal) =>
        side.invokeCommand(command, args, signal),
      );
    },
    serverSide: () => {
      const side = serverSide();
      return {
        ...side,
        responder: operationResponder(SERVER_REQUESTS, side.requests, refuseUnknownCommand),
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

import {
  hostCommandInputRecordSchema,
  remoteFailure,
  type RemoteFailure,
} from "@openducktor/contracts";
import {
  RUNNER_SIDE_CHATS_CAPABILITY,
  type RunnerChannelRequest,
  runnerWelcomeSchema,
  selectRunnerProtocolVersion,
  SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
  type RunnerProtocolRange,
  type RunnerWelcome,
} from "@openducktor/contracts/runner-link";
import { HostChannelRequestError } from "@openducktor/contracts/channel";
import { readWire } from "@openducktor/contracts/wire-reader";
import type { HostChannelReply } from "../../ports/runner-link-channel-port";
import {
  createRunnerLinkEnd,
  type RunnerLinkEnd,
  type RunnerLinkEndOptions,
} from "./runner-link-end";

const rangeText = ({ min, max }: RunnerProtocolRange): string =>
  min === max ? `version ${min}` : `versions ${min} to ${max}`;

/** The refusal of a runner whose protocol versions do not overlap the versions of the server. */
const runnerProtocolMismatch = (
  server: RunnerProtocolRange,
  runner: RunnerProtocolRange,
): RemoteFailure => {
  const outdated = runner.max < server.min ? "runner" : "server";
  return remoteFailure(
    "protocol_mismatch",
    `The runner uses runner protocol ${rangeText(runner)}, and the server uses runner protocol ${rangeText(server)}.`,
    `Update the ${outdated} to the OpenDucktor version of the ${outdated === "runner" ? "server" : "runner"}.`,
  );
};

const refusal = (failure: RemoteFailure): HostChannelReply => ({
  error: { kind: "refused", failure },
});

const unknownControl = refusal(
  remoteFailure(
    "invalid_protocol",
    "This end of the runner link does not take this request.",
    "Update the server and the runner to the same OpenDucktor version.",
  ),
);

function needsSideChats(request: RunnerChannelRequest): boolean {
  if (request.method !== "invoke") return false;
  if (request.command === "live.sideChatFork") return true;
  if (request.command !== "live.forkSession") return false;
  const input = hostCommandInputRecordSchema.safeParse(request.args.input);
  return input.success && input.data.activeForkMessageId !== undefined;
}

type LinkEndInput = Pick<RunnerLinkEndOptions, "transport" | "responder" | "reportFailure">;

export type ServerRunnerLink = {
  end: RunnerLinkEnd;
  /** Resolves with the runner ID when the runner sent a `runner.hello` that the server accepted. */
  welcomed: Promise<string>;
};

/**
 * The server end of a runner link. It takes no `invoke` request until the runner sent
 * `runner.hello`. A runner without a common protocol version gets `protocol_mismatch`, and the
 * server then closes the link.
 */
export const acceptRunnerLink = ({
  onHostEvent,
  onHostEventBatch,
  onJournalFrame,
  ...link
}: LinkEndInput & {
  onHostEvent(body: Uint8Array): void;
  onHostEventBatch(boundary: "start" | "end"): void;
  onJournalFrame(frame: { cursor: number; body: Uint8Array }): void;
}): ServerRunnerLink => {
  let runnerId: string | null = null;
  let sideChats = false;
  let resolveWelcomed: (runnerId: string) => void = () => {};
  let rejectWelcomed: (cause: unknown) => void = () => {};
  const welcomed = new Promise<string>((resolve, reject) => {
    resolveWelcomed = resolve;
    rejectWelcomed = reject;
  });
  const end = createRunnerLinkEnd({
    ...link,
    refusal: () =>
      runnerId
        ? null
        : remoteFailure(
            "invalid_protocol",
            "The runner sent a request before runner.hello.",
            "Start the runner link with runner.hello.",
          ),
    control: (request) => {
      if (request.method !== "runner.hello" || runnerId) return unknownControl;
      const protocolVersion = selectRunnerProtocolVersion(
        SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
        request.supportedProtocolVersions,
      );
      if (protocolVersion === null) {
        const failure = runnerProtocolMismatch(
          SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
          request.supportedProtocolVersions,
        );
        rejectWelcomed(new Error(`${failure.message} ${failure.nextAction}`));
        // The refusal goes out before the link closes.
        setImmediate(() => end.close(new Error(failure.message)));
        return refusal(failure);
      }
      runnerId = request.runnerId;
      sideChats = request.optionalCapabilities.includes(RUNNER_SIDE_CHATS_CAPABILITY);
      resolveWelcomed(runnerId);
      const welcome: RunnerWelcome = {
        protocolVersion,
        optionalCapabilities: sideChats ? [RUNNER_SIDE_CHATS_CAPABILITY] : [],
      };
      return { result: welcome };
    },
    onHostEvent,
    onHostEventBatch,
    onJournalFrame,
    onClose: rejectWelcomed,
  });
  return {
    welcomed,
    end: {
      ...end,
      request(request, options) {
        if (!sideChats && needsSideChats(request)) {
          return Promise.reject(
            new HostChannelRequestError({
              kind: "refused",
              failure: remoteFailure(
                "function_unavailable",
                "The runner does not support side chats.",
                "Update the runner to the server version.",
              ),
            }),
          );
        }
        return end.request(request, options);
      },
    },
  };
};

/**
 * The runner end of a runner link. It sends `runner.hello` and resolves when the server welcomed
 * the runner. It rejects with the refusal of the server, such as `protocol_mismatch`.
 */
export const connectRunnerLink = async ({
  runnerId,
  appVersion,
  ...link
}: LinkEndInput & {
  runnerId: string;
  appVersion: string;
}): Promise<RunnerLinkEnd> => {
  const end = createRunnerLinkEnd({
    ...link,
    refusal: () => null,
    control: () => unknownControl,
  });
  const reply = await end.request({
    method: "runner.hello",
    runnerId,
    appVersion,
    supportedProtocolVersions: SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
    optionalCapabilities: [RUNNER_SIDE_CHATS_CAPABILITY],
  });
  if (readWire(runnerWelcomeSchema, reply).status !== "read") {
    end.close(new Error("The server sent an invalid runner welcome."));
    throw new Error("The server sent an invalid runner welcome.");
  }
  return end;
};

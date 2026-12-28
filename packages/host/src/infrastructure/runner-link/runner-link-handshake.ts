import {
  hostCommandInputRecordSchema,
  MEDIA_PREVIEW_CAPABILITY,
  requiresSubagentCallerCapability,
  remoteFailure,
  type RemoteFailure,
} from "@openducktor/contracts";
import {
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_SESSION_LEFTOVER_CAPABILITY,
  RUNNER_SIDE_CHATS_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  type RunnerChannelRequest,
  runnerWelcomeSchema,
  mcpToolInvokeInputSchema,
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

const CAPABILITIES = [
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_SESSION_LEFTOVER_CAPABILITY,
  RUNNER_SIDE_CHATS_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
];
function unsupportedFeature(
  request: RunnerChannelRequest,
  capabilities: ReadonlySet<string>,
): string | null {
  if (request.method !== "invoke") return null;
  if (!capabilities.has(RUNNER_SIDE_CHATS_CAPABILITY) && needsSideChats(request))
    return "side chats";
  if (
    request.command === "filesystem_read_text_file" &&
    request.args.mediaPreview === true &&
    !capabilities.has(MEDIA_PREVIEW_CAPABILITY)
  )
    return "media previews";
  if (!capabilities.has(RUNNER_SUBAGENTS_CAPABILITY) && request.command.startsWith("live.")) {
    const input = hostCommandInputRecordSchema.safeParse(request.args.input);
    const scope = input.success && hostCommandInputRecordSchema.safeParse(input.data.sessionScope);
    if (
      input.success &&
      (input.data.delegation !== undefined ||
        input.data.notice !== undefined ||
        (scope && scope.success && scope.data.subagent !== undefined))
    )
      return "OpenDucktor subagents";
  }
  if (
    !capabilities.has(RUNNER_MODEL_SELECTION_CAPABILITY) &&
    (request.command === "runtimeProfiles.planPatch" ||
      request.command === "runnerSettings.commitReviewed")
  ) {
    const record = hostCommandInputRecordSchema;
    const edit = record.safeParse(
      request.command === "runtimeProfiles.planPatch" ? request.args : request.args.profileEdit,
    );
    const patch = record.safeParse(edit.success ? edit.data.patch : null);
    if (
      patch.success &&
      [patch.data.create, patch.data.update].some(
        (rows) =>
          Array.isArray(rows) &&
          rows.some((row) => {
            const profile = record.safeParse(row);
            return profile.success && profile.data.disabledModels !== undefined;
          }),
      )
    )
      return "runtime model preferences";
  }
  return null;
}

function needsSideChats(request: RunnerChannelRequest): boolean {
  if (request.method !== "invoke") return false;
  if (request.command === "live.sideChatFork") return true;
  if (request.command !== "live.forkSession") return false;
  const input = hostCommandInputRecordSchema.safeParse(request.args.input);
  return input.success && input.data.activeForkMessageId !== undefined;
}

type LinkEndInput = Pick<RunnerLinkEndOptions, "transport" | "responder" | "reportFailure">;

export type ServerRunnerLink = {
  capabilities: ReadonlySet<string>;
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
  const capabilities = new Set<string>();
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
      for (const capability of CAPABILITIES)
        if (request.optionalCapabilities.includes(capability)) capabilities.add(capability);
      resolveWelcomed(runnerId);
      const welcome: RunnerWelcome = {
        protocolVersion,
        optionalCapabilities: [...capabilities],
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
    capabilities,
    end: {
      ...end,
      request(request, options) {
        const feature = unsupportedFeature(request, capabilities);
        if (feature) {
          return Promise.reject(
            new HostChannelRequestError({
              kind: "refused",
              failure: remoteFailure(
                "function_unavailable",
                `The runner does not support ${feature}.`,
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
    optionalCapabilities: CAPABILITIES,
  });
  const welcome = readWire(runnerWelcomeSchema, reply);
  if (welcome.status !== "read") {
    end.close(new Error("The server sent an invalid runner welcome."));
    throw new Error("The server sent an invalid runner welcome.");
  }
  if (welcome.data.optionalCapabilities.includes(RUNNER_SUBAGENTS_CAPABILITY)) return end;
  return {
    ...end,
    request(request, options) {
      if (request.method === "invoke" && request.command === "mcp.toolInvoke") {
        const call = mcpToolInvokeInputSchema.safeParse(request.args);
        if (
          call.success &&
          requiresSubagentCallerCapability(call.data.toolName) &&
          call.data.caller &&
          !("rejected" in call.data.caller)
        ) {
          return end.request({ ...request, args: { ...request.args, caller: null } }, options);
        }
      }
      return end.request(request, options);
    },
  };
};

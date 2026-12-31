import {
  hostCommandInputRecordSchema,
  MEDIA_PREVIEW_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  BROWSER_VIDEO_CAPABILITY,
  requiresSubagentCallerCapability,
  remoteFailure,
  type RemoteFailure,
} from "@openducktor/contracts";
import {
  RUNNER_SIDE_CHATS_CAPABILITY,
  RUNNER_USAGE_HISTORIES,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_CAPABILITIES,
  RUNNER_DURABLE_JOURNAL,
  RUNNER_STREAMS,
  SOLO_USER_ID,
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

export const refusal = (failure: RemoteFailure): HostChannelReply => ({
  error: { kind: "refused", failure },
});

const unknownControl = refusal(
  remoteFailure(
    "invalid_protocol",
    "This end of the runner link does not take this request.",
    "Update the server and the runner to the same OpenDucktor version.",
  ),
);

function unsupportedFeature(
  request: RunnerChannelRequest,
  capabilities: ReadonlySet<string>,
): string | null {
  if (request.method !== "invoke") return null;
  if (
    request.command === "browser_tab_open" &&
    request.args.page === "host" &&
    !capabilities.has(REMOTE_BROWSER_CAPABILITY)
  )
    return "live browser tabs";
  if (
    !capabilities.has(RUNNER_USAGE_HISTORIES) &&
    (request.command === "usage.histories" ||
      (request.command === "usage.read" && request.args.excludeSourceIds !== undefined))
  )
    return "shared usage histories";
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

type LinkEndInput = Pick<
  RunnerLinkEndOptions,
  "transport" | "responder" | "reportFailure" | "onClose" | "onDrain" | "onStream"
>;
export type LinkHello = Extract<RunnerChannelRequest, { method: "runner.hello" }>;
export type LinkAdmission = {
  runnerId: string;
  serverId: string;
  displayName?: string | undefined;
  appliedCursor: number;
};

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
  onJournalFault,
  admission,
  onWelcome,
  onClose,
  ...link
}: LinkEndInput & {
  admission?: LinkAdmission | undefined;
  onWelcome?(hello: LinkHello, welcome: RunnerWelcome): void;
  onHostEvent(body: Uint8Array): void;
  onHostEventBatch(boundary: "start" | "end"): void;
  onJournalFrame(frame: { cursor: number; body: Uint8Array }): void;
  onJournalFault?(message: string): void;
}): ServerRunnerLink => {
  let runnerId: string | null = null;
  const capabilities = new Set<string>();
  const helloResult = Promise.withResolvers<string>();
  const refuseHello = (failure: RemoteFailure) => {
    helloResult.reject(new Error(`${failure.message} ${failure.nextAction}`));
    // The refusal goes out before the link closes.
    setImmediate(() => end.close(new Error(failure.message)));
    return refusal(failure);
  };
  const requireHello = () => {
    if (!runnerId) throw new Error("The runner must send runner.hello first.");
  };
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
      if (admission && admission.runnerId !== request.runnerId)
        return refuseHello(
          remoteFailure(
            "invalid_protocol",
            "The runner ID does not match the admitted credential.",
            "Register the original runner again.",
          ),
        );
      const protocolVersion = selectRunnerProtocolVersion(
        SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
        request.supportedProtocolVersions,
      );
      if (protocolVersion === null)
        return refuseHello(
          runnerProtocolMismatch(
            SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
            request.supportedProtocolVersions,
          ),
        );
      runnerId = request.runnerId;
      for (const capability of [...RUNNER_CAPABILITIES, BROWSER_VIDEO_CAPABILITY].filter(
        (capability) =>
          request.optionalCapabilities.includes(capability) &&
          (capability !== RUNNER_DURABLE_JOURNAL || admission !== undefined) &&
          (capability !== RUNNER_STREAMS || link.onStream !== undefined),
      ))
        capabilities.add(capability);
      const welcome: RunnerWelcome = {
        protocolVersion,
        optionalCapabilities: [...capabilities],
        ...(admission && { serverId: admission.serverId }),
        ...(admission?.displayName &&
          capabilities.has(REMOTE_BROWSER_CAPABILITY) && { displayName: admission.displayName }),
        ...(admission &&
          capabilities.has(RUNNER_DURABLE_JOURNAL) && {
            appliedCursor: admission.appliedCursor,
          }),
      };
      onWelcome?.(request, welcome);
      helloResult.resolve(runnerId);
      return { result: welcome };
    },
    onHostEvent: (body) => {
      requireHello();
      onHostEvent(body);
    },
    onHostEventBatch: (boundary) => {
      requireHello();
      onHostEventBatch(boundary);
    },
    onJournalFrame: (frame) => {
      requireHello();
      onJournalFrame(frame);
    },
    onJournalFault: (message) => {
      requireHello();
      onJournalFault?.(message);
    },
    onStream: (header, body) => {
      if (!capabilities.has(RUNNER_STREAMS)) throw new Error("Runner streams were not negotiated.");
      link.onStream?.(header, body);
    },
    onClose: (cause) => {
      helloResult.reject(cause);
      onClose?.(cause);
    },
  });
  return {
    welcomed: helloResult.promise,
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
  browserVideo = false,
  runnerId,
  appVersion,
  platform,
  instanceId,
  serverId,
  onJournalAck,
  ...link
}: LinkEndInput & {
  browserVideo?: boolean;
  runnerId: string;
  appVersion: string;
  platform?: string;
  instanceId?: string;
  serverId?: string;
  onJournalAck?: (cursor: number) => void;
}): Promise<RunnerLinkEnd & { welcome: RunnerWelcome }> => {
  let welcome: RunnerWelcome | undefined;
  const optionalCapabilities = [
    ...RUNNER_CAPABILITIES,
    ...(browserVideo ? [BROWSER_VIDEO_CAPABILITY] : []),
  ].filter(
    (capability) =>
      (capability !== RUNNER_DURABLE_JOURNAL || onJournalAck !== undefined) &&
      (capability !== RUNNER_STREAMS || link.onStream !== undefined),
  );
  const end = createRunnerLinkEnd({
    ...link,
    refusal: () =>
      welcome
        ? null
        : remoteFailure(
            "invalid_protocol",
            "The server sent a request before the runner verified its welcome.",
            "Complete runner.hello before sending work.",
          ),
    control: () => unknownControl,
    onJournalAck: (cursor) => {
      if (!welcome?.optionalCapabilities.includes(RUNNER_DURABLE_JOURNAL))
        throw new Error("Unexpected runner journal acknowledgement.");
      onJournalAck?.(cursor);
    },
    onStream: (header, body) => {
      if (!welcome?.optionalCapabilities.includes(RUNNER_STREAMS))
        throw new Error("Runner streams were not negotiated.");
      link.onStream?.(header, body);
    },
  });
  const reply = await end.request({
    method: "runner.hello",
    runnerId,
    appVersion,
    platform,
    instanceId,
    userId: SOLO_USER_ID,
    supportedProtocolVersions: SUPPORTED_RUNNER_PROTOCOL_VERSIONS,
    optionalCapabilities,
  });
  const read = readWire(runnerWelcomeSchema, reply);
  const versions = SUPPORTED_RUNNER_PROTOCOL_VERSIONS;
  if (
    read.status !== "read" ||
    read.data.protocolVersion < versions.min ||
    read.data.protocolVersion > versions.max ||
    (serverId && read.data.serverId !== serverId) ||
    (read.data.optionalCapabilities.includes(RUNNER_DURABLE_JOURNAL) &&
      read.data.appliedCursor === undefined)
  ) {
    const error = new Error(
      "The server sent an invalid runner welcome. Check the bound server and protocol version.",
    );
    end.close(error);
    throw error;
  }
  welcome = {
    ...read.data,
    optionalCapabilities: optionalCapabilities.filter((capability) =>
      read.data.optionalCapabilities.includes(capability),
    ),
  };
  if (welcome.optionalCapabilities.includes(RUNNER_SUBAGENTS_CAPABILITY))
    return { ...end, welcome };
  return {
    ...end,
    welcome,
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

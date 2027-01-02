import {
  type HostEventChannel,
  type HostEventEnvelope,
  type HostEventEnvelopeFor,
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
  type RemoteAccessState,
  RUNNER_STREAM_PROTOCOL,
} from "@openducktor/contracts";
import {
  BROWSER_EVENT_STREAM_NAME,
  createAgentSessionLiveAttachment,
  createHostClient,
  liveSessionStreamEventName,
  STARTUP_EVENT_STREAM_NAME,
  BACKGROUND_OPERATION_EVENT_STREAM_NAME,
  USAGE_EVENT_STREAM_NAME,
  type HostClient,
} from "@openducktor/host-client";
import { hostChannelInvokeError } from "@openducktor/host-client/channel";
import { isConnectionFailure } from "../lib/command-outcome";
import { errorMessage } from "../lib/errors";
import {
  CONNECTION_RECONNECTED_EVENT_KIND,
  connectionStreamWarningEvent,
  isConnectionControlEvent,
} from "../recovery/connection-control-events";
import type { HostConnection } from "./host-connection";
import { createHostConnectionStore } from "./host-connection-state";
import {
  createLocalHostChannel,
  type LocalHostChannel,
  type LocalHostChannelDependencies,
  type LocalHostChannelListener,
} from "./local-host-channel";

const RUN_EVENT_CHANNEL = "openducktor://run-event";
const AGENT_SESSION_LIVE_EVENT_CHANNEL = "openducktor://agent-session-live-event";
const AZURE_DEVOPS_CONNECTION_EVENT_CHANNEL = "openducktor://azure-devops-connection-updated";
const RUNTIME_CHANGED_EVENT_CHANNEL = "openducktor://runtime-changed";
const TASK_MERGE_STATUS_EVENT_CHANNEL = "openducktor://task-merge-status-updated";
const BRANCH_AUTO_UPDATE_EVENT_CHANNEL = "openducktor://branch-auto-update-updated";
const WORKFLOW_LIBRARY_EVENT_CHANNEL = "openducktor://workflow-library-changed";
const ROUTINES_EVENT_CHANNEL = "openducktor://routines-changed";
const BROWSER_EVENT_CHANNEL = "openducktor://browser-event";
const RUNNER_CHANGE_CHANNELS = [
  "openducktor://runners-changed",
  "openducktor://runner-transfers-updated",
  "openducktor://model-favorites-changed",
  "openducktor://model-settings-changed",
] as const;
type RunnerChange = HostEventEnvelopeFor<(typeof RUNNER_CHANGE_CHANNELS)[number]>;
const isRunnerChange = (event: HostEventEnvelope): event is RunnerChange =>
  RUNNER_CHANGE_CHANNELS.some((channel) => channel === event.channel);
const DEFAULT_EVENT_NAME = "message";
const INITIAL_CHANNEL_READY_TIMEOUT_MS = 10_000;

/** The host connection that the shell's own host channel serves. */
export type LocalHostConnection = HostConnection & {
  /** Delivers the live remote access state of the local operator. */
  observeRemoteAccess(listener: (state: RemoteAccessState) => void): Promise<() => void>;
};

export type LocalHostConnectionOptions = Pick<
  LocalHostChannelDependencies,
  "prepare" | "openSocket"
>;

/**
 * Serves the commands and event streams of the shell's own host over one host channel. The
 * channel opens on first use and closes when nothing uses it; the next use opens a new one.
 */
export const createLocalHostConnection = ({
  prepare,
  openSocket,
}: LocalHostConnectionOptions): LocalHostConnection => {
  const connectionState = createHostConnectionStore();
  let channel: LocalHostChannel | null = null;
  const current = (): LocalHostChannel => {
    if (channel) return channel;
    const created = createLocalHostChannel({
      prepare,
      openSocket,
      onDispose: () => {
        if (channel === created) channel = null;
      },
      onConnectionChange: connectionState.setState,
    });
    channel = created;
    return created;
  };

  const client: HostClient = createHostClient(async (command, args, resultSchema, options) => {
    const signal = options?.signal;
    let result: unknown;
    try {
      result = await current().request({ method: "invoke", command, args: args ?? {} }, options);
    } catch (cause) {
      // The caller stopped waiting. The host interrupts a read and keeps other work.
      if (signal?.aborted && cause === signal.reason) throw cause;
      throw hostChannelInvokeError(cause);
    }
    const parsed = resultSchema.safeParse(result);
    if (parsed.success) return parsed.data;
    throw new Error(`The host sent a ${command} result that this app cannot read.`, {
      cause: parsed.error,
    });
  });

  /**
   * Adds a listener and waits until the channel finished its first replay. A channel that cannot
   * reach the host keeps the listener: it receives the warning now, and the reconnect later.
   */
  const subscribeReady = async (
    eventChannel: HostEventChannel,
    listener: LocalHostChannelListener,
    eventName = DEFAULT_EVENT_NAME,
  ): Promise<() => void> => {
    const opened = current();
    const unsubscribe = opened.addListener({
      channel: eventChannel,
      eventName,
      listener,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        opened.ready,
        new Promise<void>((resolve, reject) => {
          timer = setTimeout(() => {
            // The connection state shows a channel that cannot reach the host.
            if (opened.readConnectionWarning() !== null) resolve();
            else reject(new Error("Timed out waiting for the host channel to open."));
          }, INITIAL_CHANNEL_READY_TIMEOUT_MS);
        }),
      ]);
      // The first open does not prove the channel is connected now. A control subscriber that
      // joins during a connection failure gets that failure before its subscription is ready.
      const warning = opened.readConnectionWarning();
      if (warning !== null) await listener(connectionStreamWarningEvent(warning));
    } catch (cause) {
      unsubscribe();
      throw cause;
    } finally {
      clearTimeout(timer);
    }
    return unsubscribe;
  };

  return {
    client,
    connectionState,
    subscribeRunEvents: (listener) =>
      // Control events report reconnects, so a listener can read the state that it missed.
      subscribeReady(RUN_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === RUN_EVENT_CHANNEL) return listener(event.payload);
      }),
    subscribeAzureDevOpsConnectionUpdates: (listener) =>
      subscribeReady(AZURE_DEVOPS_CONNECTION_EVENT_CHANNEL, (event) => {
        if (
          !isConnectionControlEvent(event) &&
          event.channel === AZURE_DEVOPS_CONNECTION_EVENT_CHANNEL
        )
          listener(event.payload);
      }),
    subscribeWorkspaceProviderSetupUpdates: (listener) =>
      subscribeReady("openducktor://workspace-provider-setup-updated", (event) => {
        if (
          !isConnectionControlEvent(event) &&
          event.channel === "openducktor://workspace-provider-setup-updated"
        )
          listener(event.payload);
      }),
    subscribeWorkspaceSessionUpdates: (listener) =>
      subscribeReady("openducktor://workspace-session-updated", (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === "openducktor://workspace-session-updated")
          return listener(event.payload);
      }),
    subscribeStartupProgress: (listener) =>
      subscribeReady(
        "openducktor://session-startup-progress",
        (event) => {
          if (
            isConnectionControlEvent(event) ||
            event.channel === "openducktor://session-startup-progress"
          )
            return listener(event);
        },
        STARTUP_EVENT_STREAM_NAME,
      ),
    subscribeBackgroundOperationProgress: (listener) =>
      subscribeReady(
        "openducktor://background-operation-progress",
        (event) => {
          if (
            isConnectionControlEvent(event) ||
            event.channel === "openducktor://background-operation-progress"
          )
            return listener(event);
        },
        BACKGROUND_OPERATION_EVENT_STREAM_NAME,
      ),
    subscribeRunnerChanges: async (listener) => {
      const channels = await Promise.allSettled(
        RUNNER_CHANGE_CHANNELS.map((channel) =>
          subscribeReady(channel, (event) => {
            // Each channel reports the same stream loss, so only the runner list forwards it.
            if (isConnectionControlEvent(event)) {
              if (channel === "openducktor://runners-changed") return listener(event);
              return;
            }
            if (isRunnerChange(event)) return listener(event);
          }),
        ),
      );
      const release = () => {
        for (const channel of channels) if (channel.status === "fulfilled") channel.value();
      };
      const failure = channels.find((channel) => channel.status === "rejected");
      if (!failure) return release;
      release();
      throw failure.reason;
    },
    subscribeRuntimeChanges: (listener) =>
      subscribeReady(RUNTIME_CHANGED_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === RUNTIME_CHANGED_EVENT_CHANNEL) return listener(event.payload);
      }),
    subscribeTaskMergeStatusUpdates: (listener) =>
      subscribeReady(TASK_MERGE_STATUS_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === TASK_MERGE_STATUS_EVENT_CHANNEL) return listener(event.payload);
      }),
    subscribeBranchAutoUpdates: (listener) =>
      subscribeReady(BRANCH_AUTO_UPDATE_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === BRANCH_AUTO_UPDATE_EVENT_CHANNEL) return listener(event.payload);
      }),
    subscribeUsageProgress: (listener) =>
      subscribeReady(
        "openducktor://usage-index-progress",
        (event) => {
          if (isConnectionControlEvent(event)) return listener(event);
          if (event.channel === "openducktor://usage-index-progress")
            return listener(event.payload);
        },
        USAGE_EVENT_STREAM_NAME,
      ),
    subscribeWorkflowLibraryChanges: (listener) =>
      subscribeReady(WORKFLOW_LIBRARY_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === WORKFLOW_LIBRARY_EVENT_CHANNEL) return listener(event.payload);
      }),
    subscribeRoutineChanges: (listener) =>
      subscribeReady(ROUTINES_EVENT_CHANNEL, (event) => {
        if (isConnectionControlEvent(event)) return listener(event);
        if (event.channel === ROUTINES_EVENT_CHANNEL) return listener(event.payload);
      }),
    connectRunnerStream: async (signal, onFrame, onClose) => {
      const { url, token } = await prepare(signal);
      const protocols = [RUNNER_STREAM_PROTOCOL];
      if (token) protocols.push(REMOTE_SOCKET_AUTHORIZATION_PREFIX + token);
      const socket = await openSocket(
        url.replace(/\/channel$/, "/runner-stream"),
        protocols,
        signal,
        onFrame,
        onClose,
      );
      return { ...socket, clientId: "local" };
    },
    subscribeBrowserTabEvents: (listener) =>
      subscribeReady(
        BROWSER_EVENT_CHANNEL,
        (event) => {
          if (isConnectionControlEvent(event)) return listener(event);
          if (event.channel === BROWSER_EVENT_CHANNEL) return listener(event.payload);
        },
        BROWSER_EVENT_STREAM_NAME,
      ),
    observeAgentSessionLive: async (input, listener) => {
      let closed = false;
      // Each attach request takes a new generation. Only the latest one can install its snapshot.
      let attachGeneration = 0;
      // An attach that lost the connection attaches again after the reconnect.
      let attached = false;
      const attachment = createAgentSessionLiveAttachment(input, listener);
      const attach = async (generation: number): Promise<void> => {
        const hostEpoch = current().readHostEpoch();
        const snapshot = await client.agentSessionLiveAttach(input);
        if (closed || generation !== attachGeneration) return;
        attachment.install(snapshot, hostEpoch);
        attached = true;
      };
      // A complete replay keeps the current state. Missed events need a new host snapshot.
      const reattach = (): void => {
        const generation = ++attachGeneration;
        attached = false;
        attachment.restart();
        attach(generation).catch((cause: unknown) => {
          // The connection state shows a lost connection.
          if (!closed && generation === attachGeneration && !isConnectionFailure(cause))
            listener({
              type: "fault",
              runnerId: input.runnerId,
              workspaceId: input.workspaceId,
              operation: "agent-session-live.attach",
              message: errorMessage(cause),
            });
        });
      };
      const unsubscribe = await subscribeReady(
        AGENT_SESSION_LIVE_EVENT_CHANNEL,
        (event) => {
          if (isConnectionControlEvent(event)) {
            if (
              event.kind === CONNECTION_RECONNECTED_EVENT_KIND &&
              (event.missedEvents || !attached)
            )
              reattach();
            return;
          }
          if (event.channel === AGENT_SESSION_LIVE_EVENT_CHANNEL) attachment.accept(event.payload);
        },
        liveSessionStreamEventName(input),
      );
      try {
        // A recovery before the first open can already have started a newer request.
        await attach(++attachGeneration);
      } catch (cause) {
        if (!isConnectionFailure(cause)) {
          unsubscribe();
          throw cause;
        }
      }
      return () => {
        closed = true;
        unsubscribe();
      };
    },
    subscribeTaskStream: async (input, onFrame, onTerminalFailure) => {
      let subscription: Awaited<ReturnType<LocalHostChannel["subscribeTaskEvents"]>>;
      try {
        subscription = await current().subscribeTaskEvents(input, onFrame, onTerminalFailure);
      } catch (cause) {
        throw hostChannelInvokeError(cause);
      }
      return {
        subscriptionId: subscription.subscriptionId,
        acknowledge: async (cursor) => {
          try {
            await subscription.acknowledge(cursor);
          } catch (cause) {
            throw hostChannelInvokeError(cause);
          }
        },
        unsubscribe: () => subscription.unsubscribe(),
      };
    },
    subscribeNotificationStream: async (onFrame, onFailure) =>
      current().subscribeNotifications(onFrame, onFailure),
    observeRemoteAccess: async (listener) => current().observeRemoteAccess(listener),
  };
};

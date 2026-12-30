import { isConnectionFailure, runnerUnavailableFor } from "../lib/command-outcome";
import { errorMessage } from "../lib/errors";
import { clearUsageReports, refreshUsageReports } from "../queries/usage";
import { withWorkflowRecovery } from "../queries/workflows";
import type {
  AgentSessionLiveAttachInput,
  HostEventEnvelope,
  RunnersListResult,
} from "@openducktor/contracts";
import {
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_HOST_CHANNEL_PROBE_CAPABILITY,
  REMOTE_RUNNER_CAPABILITIES,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_PULL_REQUEST_SEARCH_CAPABILITY,
  REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY,
  REMOTE_COMPACT_TASK_LIST_CAPABILITY,
  REMOTE_RUNTIME_PROFILES_CAPABILITY,
  REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
  REMOTE_SESSION_HTML_PREVIEWS_CAPABILITY,
  REMOTE_WORKFLOW_DESIGNER_CAPABILITY,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
  REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  REMOTE_SUBAGENTS_CAPABILITY,
  REMOTE_MODEL_SELECTION_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  FILE_DOWNLOAD_CAPABILITY,
  EXTERNAL_FILE_STREAMS_CAPABILITY,
  type RemoteClientKind,
} from "@openducktor/contracts/remote-host";
import {
  createAgentSessionLiveAttachment,
  HostUnreachableError,
  liveSessionStreamEventName,
} from "@openducktor/host-client";
import {
  createRemoteHostClient,
  isRemotePairingFailure,
  RemoteConnectionError,
  type RemoteHostClient,
  type RemoteSynchronizationContext,
  type RemoteTransport,
  type RemoteAuthorizationStore,
  type RemoteConnectInput,
} from "@openducktor/host-client/remote";
import type { QueryClient } from "@tanstack/react-query";
import {
  type ConnectionControlListener,
  type HostConnection,
  logListenerFailure,
} from "../connection/host-connection";
import { connectionStreamWarningEvent } from "./connection-control-events";
import { createNotificationFrameRelay } from "./notification-frame-relay";
import { remoteConnectionState } from "./remote-connection-state";
import { synchronizeConnectionState } from "./state-recovery";
import { createRemoteTaskSubscriptions, waitForRemoteAdmission } from "./task-subscriptions";

type LiveOwner = {
  input: AgentSessionLiveAttachInput;
  attachment: ReturnType<typeof createAgentSessionLiveAttachment>;
  /** False from the start of an attach until its snapshot arrives. */
  attached: boolean;
  restoring: Promise<void> | null;
};

/** Recovers platform state, such as a terminal view, before remote work unlocks. */
type RemoteRecoveryOwner = (signal: AbortSignal) => Promise<void>;

export type RemoteHostConnection = HostConnection & {
  remote: RemoteHostClient;
  /** Runs `recover` after each admission, before remote work unlocks, until you stop it. */
  subscribeRecovery(recover: RemoteRecoveryOwner): () => void;
  /** Resolves when the host admits this client. Rejects on a connection failure or abort. */
  waitForAdmission(signal?: AbortSignal): Promise<void>;
};

export type RemoteHostConnectionOptions = {
  endpoint: string;
  /** The client app version that the host reports in compatibility failures. */
  version: string;
  transport: RemoteTransport;
  /** The query client of the same client connection. Recovery refetches its active reads. */
  queryClient: QueryClient;
  authorizationStore: RemoteAuthorizationStore;
  clientKind: RemoteClientKind;
  initialConnect?: RemoteConnectInput | undefined;
};

const remoteClientHello = (version: string, clientKind: RemoteClientKind) => ({
  appVersion: version,
  supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
  requiredCapabilities: [...REMOTE_BASELINE_CAPABILITIES],
  // Without composer predictions, the client hides their setting.
  optionalCapabilities: [
    ...(clientKind === "mobile" ? [REMOTE_HOST_CHANNEL_PROBE_CAPABILITY] : []),
    ...REMOTE_RUNNER_CAPABILITIES,
    REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
    REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
    REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
    REMOTE_COMPACT_TASK_LIST_CAPABILITY,
    REMOTE_SESSION_HTML_PREVIEWS_CAPABILITY,
    REMOTE_AGENT_ASSETS_CAPABILITY,
    REMOTE_PULL_REQUEST_SEARCH_CAPABILITY,
    REMOTE_WORKFLOW_DESIGNER_CAPABILITY,
    REMOTE_RUNTIME_PROFILES_CAPABILITY,
    REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
    REMOTE_SHARED_REPO_FILES_CAPABILITY,
    REMOTE_SESSION_MCP_CAPABILITY,
    REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
    REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY,
    REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
    REMOTE_SESSION_MENTIONS_CAPABILITY,
    REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
    REMOTE_SUBAGENTS_CAPABILITY,
    REMOTE_MODEL_SELECTION_CAPABILITY,
    REMOTE_SIDE_CHATS_CAPABILITY,
    REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
    REMOTE_SESSION_SNOOZE_CAPABILITY,
    REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
    MEDIA_PREVIEW_CAPABILITY,
    FILE_DOWNLOAD_CAPABILITY,
    EXTERNAL_FILE_STREAMS_CAPABILITY,
  ],
});

/**
 * Connects once to confirm that this client can use the host, then releases the admission. With a
 * code and no valid saved access, it pairs and saves the access first. The next connection to
 * `endpoint` uses the saved access, so a page can check a host before it switches to it.
 */
export const confirmRemoteAccess = async ({
  endpoint,
  version,
  transport,
  authorizationStore,
  clientKind,
  pairingCode,
  signal,
}: Omit<RemoteHostConnectionOptions, "queryClient" | "initialConnect"> & {
  pairingCode?: string | undefined;
  signal?: AbortSignal;
}): Promise<void> => {
  const remote = createRemoteHostClient(
    endpoint,
    remoteClientHello(version, clientKind),
    transport,
    // The check restores no work, so the admission needs no state recovery.
    async () => {},
    { store: authorizationStore, clientKind },
  );
  try {
    await remote.connect({
      ...(pairingCode !== undefined && { pairingCode }),
      ...(signal && { signal }),
    });
  } finally {
    await remote.disconnect();
  }
};

/** Shares one remote host connection across views and waits for their recovery before work unlocks. */
export const createRemoteHostConnection = ({
  endpoint,
  version,
  transport,
  queryClient,
  authorizationStore,
  clientKind,
  initialConnect,
}: RemoteHostConnectionOptions): RemoteHostConnection => {
  const notifications = createNotificationFrameRelay();
  const live = new Set<LiveOwner>();
  const recoveryOwners = new Set<RemoteRecoveryOwner>();
  const controls = new Set<ConnectionControlListener>();
  const waitForAdmission = (signal?: AbortSignal) => waitForRemoteAdmission(remote, signal);
  /** Attaches the owner. `gap` drops the changes held since the connection dropped. */
  const restoreLive = (owner: LiveOwner, gap: boolean): Promise<void> => {
    if (owner.restoring) return owner.restoring;
    if (gap) owner.attachment.restart();
    owner.attached = false;
    owner.restoring = waitForAdmission()
      .then(() => remote.client.agentSessionLiveAttach(owner.input))
      .then((snapshot) => {
        if (!live.has(owner)) return;
        owner.attached = true;
        owner.attachment.install(snapshot, remote.readState().host?.hostInstanceId);
      })
      .finally(() => {
        owner.restoring = null;
      });
    return owner.restoring;
  };
  /**
   * Attaches the owners that an offline runner refused. A runner that outlives a host restart keeps
   * its instance, so the checkout inventory can show no change that replaces the owner.
   */
  const restoreReturnedRunners = ({ runners }: RunnersListResult): void => {
    for (const owner of live) {
      const { runnerId } = owner.input;
      if (owner.attached || owner.restoring) continue;
      if (!runners.some((row) => row.runnerId === runnerId && row.status === "online")) continue;
      restoreLive(owner, true).catch((cause: unknown) => {
        // The next runner event or connection recovery attaches again.
        if (runnerUnavailableFor(cause, runnerId) || isConnectionFailure(cause)) return;
        owner.attachment.accept({ type: "fault", ...owner.input, message: errorMessage(cause) });
      });
    }
  };
  const synchronize = async (context: RemoteSynchronizationContext) => {
    // The replay ran before this step. When it has every missed live change of a repository, its
    // owner keeps its state and transcripts and receives those changes in order, as if the
    // connection had stayed up. A gap or another host needs a new snapshot and history.
    const hostChanged =
      context.hostChanged ||
      (context.previousHostInstanceId !== null && context.hostReplay.hostChanged);
    // Another host instance at the same endpoint has its own history. Its Usage results go
    // before any recovery step that can fail. `context.hostChanged` covers a new instance ID, and
    // it stays set until a synchronization succeeds, so a retry clears them too.
    if (hostChanged) void clearUsageReports(queryClient);
    const restoreOwners = async () => {
      await withWorkflowRecovery(queryClient, () => {
        context.signal.throwIfAborted();
        return taskOwners.synchronize();
      });
      context.signal.throwIfAborted();
      const gaps = new Set(context.hostReplay.gaps);
      await Promise.all(
        [...live].map(async (owner) => {
          const id = owner.input.runnerId;
          try {
            if (
              hostChanged ||
              gaps.has(liveSessionStreamEventName(owner.input)) ||
              (!owner.attached && !owner.restoring)
            )
              await restoreLive(owner, true);
            else {
              owner.attachment.resume();
              await owner.restoring;
            }
          } catch (error) {
            if (!runnerUnavailableFor(error, id)) throw error;
            // The refreshed checkout inventory releases this owner, or its runner returns first.
          }
        }),
      );
      await Promise.all([...recoveryOwners].map((recover) => recover(context.signal)));
      context.signal.throwIfAborted();
    };
    // Fresh bootstrap reads can await connect; later attempts must recover owners that failed.
    if (context.generation > 1 || context.previousHostInstanceId !== null) {
      const missed =
        context.previousHostInstanceId === null ||
        context.previousHostInstanceId !== context.host.hostInstanceId ||
        context.hostReplay.hostChanged ||
        context.hostReplay.gaps.length > 0;
      await synchronizeConnectionState(
        queryClient,
        controls,
        missed,
        {
          hostChanged,
          missedEventNames: context.hostReplay.gaps,
        },
        restoreOwners,
      );
      context.signal.throwIfAborted();
      // A reset report reads again by itself; a kept one reads again after admission.
      if (!hostChanged) refreshUsageReports(queryClient);
    } else await restoreOwners();
  };
  const remote = createRemoteHostClient(
    endpoint,
    remoteClientHello(version, clientKind),
    transport,
    synchronize,
    { store: authorizationStore, clientKind },
  );
  const taskOwners = createRemoteTaskSubscriptions(remote);
  remote.subscribeState((state) => {
    // Usage shows host-wide history. It must not stay on screen once access ends. A retry or a
    // pause of the same host keeps it.
    if (isRemotePairingFailure(state.failure?.code)) void clearUsageReports(queryClient);
    if (state.status === "disconnected" || state.status === "failed" || state.status === "idle") {
      if (notifications.hasListeners()) {
        // A typed cause lets notification coordination wait quietly for a lost connection.
        notifications.fail(
          state.failure
            ? new RemoteConnectionError(state.failure)
            : new HostUnreachableError(new Error("The remote connection was lost.")),
        );
      }
      taskOwners.invalidate();
      for (const owner of live) owner.attachment.suspend();
      for (const listener of controls)
        logListenerFailure(listener(connectionStreamWarningEvent(state.failure?.message)));
    }
  });
  remote.subscribeNotifications((frame) => notifications.accept(frame));
  remote.subscribeHostEvents((event) => {
    if (event.channel === "openducktor://agent-session-live-event")
      for (const owner of live) owner.attachment.accept(event.payload);
    if (event.channel === "openducktor://runners-changed") restoreReturnedRunners(event.payload);
  });
  const subscribe = async (
    listener: (event: HostEventEnvelope) => void,
    controlListener?: ConnectionControlListener,
  ) => {
    const stop = remote.subscribeHostEvents(listener);
    if (controlListener) controls.add(controlListener);
    return () => {
      stop();
      if (controlListener) controls.delete(controlListener);
    };
  };
  const subscribeConnected = async (...args: Parameters<typeof subscribe>) => {
    const stop = await subscribe(...args);
    try {
      await remote.connect();
      return stop;
    } catch (cause) {
      stop();
      throw cause;
    }
  };
  // Admission starts before mounting. View owners add their synchronization work as they mount.
  // A disconnect by the owner, as when the user cancels Add Host, ends the attempt and leaves the
  // connection idle. That is no failure, so only a real failure goes to the log.
  void remote.connect(initialConnect).catch((cause) => {
    const state = remote.readState();
    if (state.status !== "idle" && !isRemotePairingFailure(state.failure?.code))
      console.error("Remote host connection failed", cause);
  });
  return {
    client: remote.client,
    connectionState: remoteConnectionState(remote),
    hasCapability: (capability) => remote.readState().capabilities?.includes(capability) === true,
    remote,
    waitForAdmission,
    subscribeRecovery: (recover) => {
      recoveryOwners.add(recover);
      return () => {
        recoveryOwners.delete(recover);
      };
    },
    subscribeRunnerChanges: (listener) =>
      subscribe((event) => {
        if (
          event.channel === "openducktor://runners-changed" ||
          event.channel === "openducktor://model-favorites-changed"
        )
          logListenerFailure(listener(event));
      }, listener),
    subscribeRuntimeChanges: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://runtime-changed")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeTaskMergeStatusUpdates: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://task-merge-status-updated")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeUsageProgress: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://usage-index-progress")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeWorkflowLibraryChanges: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://workflow-library-changed")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeBrowserTabEvents: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://browser-event")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeRunEvents: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://run-event")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeStartupProgress: (listener) =>
      subscribeConnected((event) => {
        if (event.channel === "openducktor://session-startup-progress")
          logListenerFailure(listener(event));
      }, listener),
    backgroundOperationHostEpoch: () => remote.readState().host?.hostInstanceId,
    subscribeBackgroundOperationProgress: (listener) =>
      subscribeConnected((event) => {
        if (event.channel === "openducktor://background-operation-progress")
          logListenerFailure(listener(event));
      }, listener),
    subscribeWorkspaceSessionUpdates: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://workspace-session-updated")
          logListenerFailure(listener(event.payload));
      }, listener),
    subscribeAzureDevOpsConnectionUpdates: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://azure-devops-connection-updated")
          listener(event.payload);
      }),
    subscribeWorkspaceProviderSetupUpdates: (listener) =>
      subscribe((event) => {
        if (event.channel === "openducktor://workspace-provider-setup-updated")
          listener(event.payload);
      }),
    observeAgentSessionLive: async (input, listener) => {
      const owner: LiveOwner = {
        input,
        attachment: createAgentSessionLiveAttachment(input, listener),
        attached: false,
        restoring: null,
      };
      live.add(owner);
      try {
        await restoreLive(owner, false);
      } catch (cause) {
        live.delete(owner);
        throw cause;
      }
      return () => {
        live.delete(owner);
      };
    },
    subscribeNotificationStream: async (onFrame, onFailure) =>
      notifications.subscribe(onFrame, onFailure),
    subscribeTaskStream: taskOwners.subscribeTaskStream,
  };
};

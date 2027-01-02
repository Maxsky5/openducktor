import {
  builtinWorkflowCatalogFixture,
  builtinWorkspaceWorkflowFixture,
} from "./workflow-fixtures";
import { createHostClient, type HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientConnection } from "../connection/client-connection";
import {
  type ClientConnectionOptions,
  createClientConnection,
} from "../connection/create-client-connection";
import { createClientQueryClient } from "../connection/client-query-client";
import type { HostConnection } from "../connection/host-connection";
import { connectedHostConnectionState } from "../connection/host-connection-state";
import type { ScheduleTask } from "../lib/scheduling";
import type { ClientFeedback } from "../platform/client-feedback";
import { type ClientStorage, createMemoryClientStorage } from "../platform/client-storage";
import type { AttachmentStager } from "../platform/device-file";
import { createFeedbackFake } from "./feedback-fake";
import { testRunnersList } from "./runner-fixture";

const unconfiguredCommand = async (command: string): Promise<never> => {
  throw new Error(`The test host has no handler for '${command}'.`);
};

const noSubscription = async () => () => {};

export type TestHostConnectionOverrides = Partial<Omit<HostConnection, "client">> & {
  client?: Partial<HostClient>;
};

/**
 * A host with the built-in read-only workflow fixture and one embedded runner, `TEST_RUNNER_ID`.
 * Other commands need handlers.
 */
export const createTestHostConnection = (
  overrides: TestHostConnectionOverrides = {},
): HostConnection => {
  const { client, ...streams } = overrides;
  return {
    client: Object.assign(
      createHostClient(unconfiguredCommand),
      {
        runnersList: async () => testRunnersList(),
        workflowCatalogGet: async () => structuredClone(builtinWorkflowCatalogFixture),
        workspaceWorkflowGet: async () => structuredClone(builtinWorkspaceWorkflowFixture),
      },
      client,
    ),
    subscribeBackgroundOperationProgress: noSubscription,
    subscribeStartupProgress: noSubscription,
    connectionState: connectedHostConnectionState,
    subscribeWorkspaceProviderSetupUpdates: noSubscription,
    subscribeWorkspaceSessionUpdates: noSubscription,
    subscribeRunnerChanges: noSubscription,
    subscribeRuntimeChanges: noSubscription,
    subscribeTaskMergeStatusUpdates: noSubscription,
    subscribeBranchAutoUpdates: noSubscription,
    subscribeUsageProgress: noSubscription,
    subscribeWorkflowLibraryChanges: noSubscription,
    subscribeRoutineChanges: noSubscription,
    subscribeBrowserTabEvents: noSubscription,
    subscribeRunEvents: noSubscription,
    subscribeAzureDevOpsConnectionUpdates: noSubscription,
    observeAgentSessionLive: noSubscription,
    subscribeNotificationStream: noSubscription,
    subscribeTaskStream: async () => ({
      subscriptionId: "test-task-stream",
      acknowledge: async () => {},
      unsubscribe: () => {},
    }),
    ...streams,
  };
};

export type TestClientConnectionOptions = {
  host?: HostConnection;
  /** Command handlers for the default test host. `host` replaces them. */
  client?: Partial<HostClient>;
  queryClient?: QueryClient;
  storage?: ClientStorage;
  feedback?: ClientFeedback;
  stageAttachment?: AttachmentStager;
  /** Replaces the draft timers. `() => () => {}` stops automatic draft writes. */
  scheduleTask?: ScheduleTask;
  forgetSessionDraftPanels?: ClientConnectionOptions["forgetSessionDraftPanels"];
};

export const createTestClientConnection = ({
  host,
  client,
  queryClient = createClientQueryClient(),
  storage = createMemoryClientStorage(),
  feedback = createFeedbackFake(),
  stageAttachment = async (file) => {
    throw new Error(`The test connection cannot stage '${file.name}'.`);
  },
  scheduleTask,
  forgetSessionDraftPanels,
}: TestClientConnectionOptions = {}): ClientConnection =>
  createClientConnection({
    host: host ?? createTestHostConnection(client ? { client } : {}),
    queryClient,
    storage,
    feedback,
    stageAttachment,
    ...(scheduleTask && { scheduleTask }),
    ...(forgetSessionDraftPanels && { forgetSessionDraftPanels }),
  });

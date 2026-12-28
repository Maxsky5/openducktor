import { seedTestRunner } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { AgentStudioSelectionState } from "./shell/agent-studio-selection-state";
import type { AgentStudioSelectedSessionState } from "./selected-session/selected-session-state";
import { EMPTY_SELECTED_SESSION_RUNTIME_DATA } from "@openducktor/frontend-core/types/selected-session-runtime-data";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import type { QueryClient } from "@tanstack/react-query";
import {
  type ComponentProps,
  createElement,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from "react";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { sonnerFeedback } from "@/lib/sonner-feedback";
import { toAgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ChecksOperationsContext, ChecksStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
export { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import {
  type AgentSessionFixtureOverrides,
  createSettingsSnapshotFixture,
  createAgentSessionFixture as createSharedAgentSessionFixture,
  createChecksStateFixture,
  createHostRuntimeStatusContextValue,
  createTaskCardFixture as createSharedTaskCardFixture,
  createTaskStoreCheckFixture as createSharedTaskStoreCheckFixture,
} from "@/test-utils/shared-test-fixtures";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { HostRuntimeStatusContextValue } from "@/types/state-slices";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { createSessionStartWorkflowRunner } from "@/test-utils/workflow-launch-client";
import { sessionIdentityFixture } from "@openducktor/frontend-core/test-support/runner-fixture";

export const taskSelectionFixture = (taskId: string): AgentStudioSelectionState => ({
  taskId,
  sessionExternalId: null,
  sessionIdentity: null,
  role: null,
  hasExplicitRoleSelection: false,
  keepSessionless: false,
});

type RuntimeDefinitionsContextValue = NonNullable<
  ComponentProps<typeof RuntimeDefinitionsContext.Provider>["value"]
>;
type ChecksStateContextValue = NonNullable<
  ComponentProps<typeof ChecksStateContext.Provider>["value"]
>;

type HookHarnessOptions = {
  /** A connection that supplies host fakes. Its query client is the harness query client. */
  connection?: ClientConnection;
  /** A query client without a connection. The harness binds it to a new test connection. */
  queryClient?: QueryClient;
  runtimeDefinitionsContextRef?: { current: RuntimeDefinitionsContextValue };
  checksStateContextRef?: { current: ChecksStateContextValue };
  hostRuntimeStatusContextRef?: { current: HostRuntimeStatusContextValue };
  wrapper?: (props: PropsWithChildren) => ReactElement;
};

const PAGE_TASK_CARD_DEFAULTS: Partial<TaskCard> = {
  title: "Task 1",
  updatedAt: "2026-02-22T12:00:00.000Z",
  createdAt: "2026-02-22T12:00:00.000Z",
};

type WorkflowAssociation = Extract<AgentSessionState["sessionAssociation"], { kind: "workflow" }>;

export const createWorkflowAssociationFixture = (
  role: WorkflowAssociation["role"],
  taskId = "task-1",
): WorkflowAssociation => ({ kind: "workflow", workspaceId: "workspace-1", taskId, role });

/** Starts a session through the host fake, and sends no message. */
export const createRunSessionStartWorkflow = (
  overrides: Partial<Parameters<typeof createSessionStartWorkflowRunner>[0]> = {},
) =>
  createSessionStartWorkflowRunner({
    workspaceId: "workspace-1",
    startAgentSession: async () => sessionIdentityFixture("session-new"),
    sendAgentMessage: async () => null,
    ...overrides,
  });

type PageAgentSessionOverrides = AgentSessionFixtureOverrides;

const PAGE_SESSION_DEFAULTS: PageAgentSessionOverrides = {
  startedAt: "2026-02-22T10:00:00.000Z",
  workingDirectory: "/repo",
};

export const createSelectedSession = (
  overrides: Partial<AgentStudioSelectedSessionState> = {},
): AgentStudioSelectedSessionState => ({
  preparation: { ready: true, error: null },
  identity: null,
  activityState: null,
  selectedModel: null,
  loadedSession: null,
  runtimeData: { ...EMPTY_SELECTED_SESSION_RUNTIME_DATA, todos: [] },
  runtimeReadiness: {
    state: "ready",
    message: null,
    isLoadingChecks: false,
    refreshChecks: async () => {},
  },
  transcriptState: { kind: "visible" },
  sessionAuxiliaryError: null,
  ...overrides,
});

export const createChecksStateContextValue = createChecksStateFixture;

export { createHostRuntimeStatusContextValue };

const TEST_CHECKS_OPERATIONS_CONTEXT = {
  refreshTaskStoreCheckForRepo: async () =>
    createSharedTaskStoreCheckFixture({
      taskStorePath: "/repo/task-stores/workspace/database.sqlite",
    }),
} satisfies ComponentProps<typeof ChecksOperationsContext.Provider>["value"];

export const createTaskStoreCheckFixture = createSharedTaskStoreCheckFixture;

export const createTaskCardFixture = (overrides: Partial<TaskCard> = {}): TaskCard =>
  createSharedTaskCardFixture(PAGE_TASK_CARD_DEFAULTS, overrides);

export const createAgentSessionFixture = (
  overrides: PageAgentSessionOverrides = {},
): AgentSessionState => createSharedAgentSessionFixture(PAGE_SESSION_DEFAULTS, overrides);

export const createAgentSessionSummaryFixture = (overrides: PageAgentSessionOverrides = {}) =>
  toAgentSessionSummary(createAgentSessionFixture(overrides));

export const createHookHarness = <Props, State>(
  useHook: (props: Props) => State,
  initialProps: Props,
  options?: HookHarnessOptions,
) => {
  const runtimeDefinitionsContextRef = options?.runtimeDefinitionsContextRef ?? {
    current: createRuntimeDefinitionsContextValue(),
  };
  const checksStateContextRef = options?.checksStateContextRef ?? {
    current: createChecksStateContextValue(),
  };
  const hostRuntimeStatusContextRef = options?.hostRuntimeStatusContextRef ?? {
    current: createHostRuntimeStatusContextValue(),
  };
  if (options?.connection && options.queryClient) {
    throw new Error("Pass either connection or queryClient to the hook harness, not both.");
  }
  // The desktop shows connection feedback with sonner, so toast assertions see it.
  const connection =
    options?.connection ??
    createTestClientConnection(
      options?.queryClient
        ? { queryClient: options.queryClient, feedback: sonnerFeedback }
        : { feedback: sonnerFeedback },
    );
  const queryClient = connection.queryClient;
  if (!options?.connection) seedTestRunner(queryClient);
  queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture(),
  );

  const renderQueryProvider = (children: ReactElement): ReactElement => {
    return createElement(ClientConnectionProvider, { connection }, children);
  };
  const renderOwnerProviders = (children: ReactNode): ReactNode => {
    if (!options?.wrapper) {
      return children;
    }

    return createElement(options.wrapper, null, children);
  };

  const wrapper = ({ children }: PropsWithChildren): ReactElement =>
    createElement(
      ChecksOperationsContext.Provider,
      { value: TEST_CHECKS_OPERATIONS_CONTEXT },
      renderQueryProvider(
        createElement(
          HostRuntimeStatusContext.Provider,
          { value: hostRuntimeStatusContextRef.current },
          createElement(
            ChecksStateContext.Provider,
            { value: checksStateContextRef.current },
            createElement(
              RuntimeDefinitionsContext.Provider,
              { value: runtimeDefinitionsContextRef.current },
              renderOwnerProviders(children),
            ),
          ),
        ),
      ),
    );

  return createSharedHookHarness(useHook, initialProps, { wrapper });
};

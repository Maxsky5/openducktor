import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { CODEX_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import {
  ActiveWorkspaceContext,
  RuntimeDefinitionsContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { createAgentMessageQueuesStore } from "@openducktor/frontend-core/sessions/agent-message-queues-store";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentMessageQueuesContext,
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import type { HostClient } from "@openducktor/host-client";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { createRuntimeDefinitionsContextValue } from "@/pages/agents/agent-studio-test-utils";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createHostRuntimeStatusContextValue,
  createRuntimeCatalogFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { WorkflowDesignerChat } from "./workflow-designer-chat";

export const DESIGNER_WORKSPACE = createWorkspaceRecordFixture({
  workspaceId: "ws-1",
  workspaceName: "Demo Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
});

const MODEL_CATALOG = createRuntimeCatalogFixture({
  models: {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [
      {
        id: "openai/gpt-5",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5",
        modelName: "GPT-5",
        variants: [],
      },
    ],
    defaultModelsByProvider: { openai: "gpt-5" },
    profiles: [],
  },
});

/** The host commands that a new chat of the Workflow designer reads: settings and models. */
export const designerChatClient = (): Partial<HostClient> => ({
  workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
  workspaceGetRepoConfig: async () => ({
    ...effectiveRepoConfigFixture({
      workspaceId: DESIGNER_WORKSPACE.workspaceId,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
    }),
    workspaceName: DESIGNER_WORKSPACE.workspaceName,
    defaultModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    agentStudioState: { openTaskIds: [] },
    blockedSharedSettings: null,
  }),
  agentRuntimeLoadCatalog: async () => MODEL_CATALOG,
});

/** Renders the shown Workflow designer chat of `DESIGNER_WORKSPACE` with the app providers. */
export const renderDesignerChat = (
  connection: ClientConnection,
  children?: ReactNode,
  initialUrl = "/",
) =>
  render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryProvider connection={connection}>
        <ActiveWorkspaceContext
          value={{ activeWorkspace: DESIGNER_WORKSPACE, setActiveWorkspace: () => {} }}
        >
          <WorkspaceStateContext
            value={createWorkspaceStateFixture({ activeWorkspace: DESIGNER_WORKSPACE })}
          >
            <RuntimeDefinitionsContext
              value={createRuntimeDefinitionsContextValue({
                runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
                loadRepoRuntimeCatalog: async () => MODEL_CATALOG,
              })}
            >
              <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
                <AgentSessionsContext value={createAgentSessionsStore()}>
                  <AgentSessionReadModelStateContext
                    value={{
                      sessionReadModelLoadState: {
                        kind: "ready",
                        workspaceId: DESIGNER_WORKSPACE.workspaceId,
                      },
                      workspaceSessionRecordsError: null,
                      reloadSessionReadModel: () => {},
                      getSessionFault: () => null,
                    }}
                  >
                    <AgentSessionHistoryLoadContext
                      value={{ loadAgentSessionHistory: async () => null }}
                    >
                      <AgentMessageQueuesContext value={createAgentMessageQueuesStore()}>
                        <AgentOperationsContext value={createAgentOperationsFixture()}>
                          <SettingsModalProvider>
                            <WorkspacePreviewTransitionGuardProvider>
                              {children}
                              <WorkflowDesignerChat isShown />
                            </WorkspacePreviewTransitionGuardProvider>
                          </SettingsModalProvider>
                        </AgentOperationsContext>
                      </AgentMessageQueuesContext>
                    </AgentSessionHistoryLoadContext>
                  </AgentSessionReadModelStateContext>
                </AgentSessionsContext>
              </HostRuntimeStatusContext>
            </RuntimeDefinitionsContext>
          </WorkspaceStateContext>
        </ActiveWorkspaceContext>
      </QueryProvider>
    </MemoryRouter>,
  );

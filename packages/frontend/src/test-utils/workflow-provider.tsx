import type { CompiledWorkflowCatalog } from "@openducktor/workflows";
import { useState, type PropsWithChildren } from "react";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  createTaskCardFixture,
  toWireTaskCard,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  builtinCompiledCatalogFixture,
  builtinWorkspaceWorkflowsFixture,
} from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { taskQueryKeys } from "@openducktor/frontend-core/queries/tasks";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";

/**
 * A host workflow for component tests that do not exercise metadata loading. A test can give
 * another compiled catalog, such as one with more workflows.
 */
export function WorkflowTestProvider({
  children,
  catalog = builtinCompiledCatalogFixture,
}: PropsWithChildren<{ catalog?: CompiledWorkflowCatalog }>) {
  const [connection] = useState(() => {
    const task = createTaskCardFixture({ id: "task-1" });
    const connection = createTestClientConnection({
      client: { tasksListAll: async () => [toWireTaskCard(task)] },
    });
    connection.queryClient.setQueryData(workflowQueryKeys.catalog, catalog);
    connection.queryClient.setQueryData(
      workflowQueryKeys.workspace({ workspaceId: "workspace-1" }),
      builtinWorkspaceWorkflowsFixture,
    );
    connection.queryClient.setQueryData(
      taskQueryKeys.unfilteredRepoData({ workspaceId: "workspace-1" }),
      {
        tasks: [task],
      },
    );
    return connection;
  });
  return (
    <ClientConnectionProvider connection={connection}>
      <ActiveWorkspaceContext
        value={{
          activeWorkspace: {
            workspaceId: "workspace-1",
            workspaceName: "Workspace",
            checkouts: testWorkspaceRecordCheckouts("/repo"),
          },
          setActiveWorkspace: () => {},
        }}
      >
        {children}
      </ActiveWorkspaceContext>
    </ClientConnectionProvider>
  );
}

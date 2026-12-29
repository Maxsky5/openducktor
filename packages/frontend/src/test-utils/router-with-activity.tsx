import { createWorkspaceActivityObserverStub } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router";
import { createTaskWorkflowActionsFixture } from "./shared-test-fixtures";

const actions = createTaskWorkflowActionsFixture();

/**
 * A task details sheet links to the workflow of the task, shows its live role lane, and runs the
 * task actions of the app.
 */
export const RouterWithActivity = ({ children }: PropsWithChildren) => (
  <MemoryRouter>
    <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
      <TaskWorkflowActionsContext value={actions}>{children}</TaskWorkflowActionsContext>
    </WorkspaceActivityContext.Provider>
  </MemoryRouter>
);

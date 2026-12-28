import { createWorkspaceActivityObserverStub } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router";

/** A task details sheet links to the workflow of the task and shows its live role lane. */
export const RouterWithActivity = ({ children }: PropsWithChildren) => (
  <MemoryRouter>
    <WorkspaceActivityContext.Provider value={createWorkspaceActivityObserverStub()}>
      {children}
    </WorkspaceActivityContext.Provider>
  </MemoryRouter>
);

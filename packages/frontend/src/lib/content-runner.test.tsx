import { expect, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { WorkspaceScopeContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  testTwoRunnerWorkspace,
  TEST_RUNNER_ID,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import { TaskContentRunner } from "./content-runner";
import { closeLinkMenu, linkMenuRequest } from "./link-open";

test("task Markdown uses its assigned runner or the workspace selection for an unassigned task", async () => {
  const { list, checkouts, remote } = testTwoRunnerWorkspace();
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const workspace = createWorkspaceRecordFixture({ workspaceId: "repo", checkouts });
  connection.runnerSelection.select("repo", remote.runnerId);
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceScopeContext value={{ activeWorkspace: workspace, workspaces: [workspace] }}>
        <TaskContentRunner workspaceId="repo" runnerId={TEST_RUNNER_ID}>
          <MarkdownRenderer markdown="[Assigned](http://localhost:3000)" />
        </TaskContentRunner>
        <TaskContentRunner workspaceId="repo" runnerId={null}>
          <MarkdownRenderer markdown="[Unassigned](http://localhost:3000)" />
        </TaskContentRunner>
      </WorkspaceScopeContext>
    </QueryProvider>,
  );
  try {
    fireEvent.click(view.getByRole("link", { name: "Assigned" }));
    expect(linkMenuRequest()?.source?.runnerId).toBe(TEST_RUNNER_ID);
    fireEvent.contextMenu(view.getByRole("link", { name: "Unassigned" }));
    expect(linkMenuRequest()?.source).toMatchObject({
      runnerId: remote.runnerId,
      workspaceId: "repo",
    });
  } finally {
    closeLinkMenu();
    view.unmount();
    await connection.dispose();
  }
});

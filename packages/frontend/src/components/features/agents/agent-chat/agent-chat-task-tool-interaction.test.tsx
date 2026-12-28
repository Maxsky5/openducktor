import { expect, test } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import {
  ActiveWorkspaceContext,
  TaskSnapshotContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";
import {
  createPublicTaskSummaryFixture,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { RouterWithActivity } from "@/test-utils/router-with-activity";

const task = createTaskCardFixture({
  id: "created-task",
  title: "Created task detail",
  description: "The full task description.",
});

function renderTaskCard() {
  const activeWorkspace = createWorkspaceRecordFixture({ workspaceId: "workspace-a" });
  return render(
    <QueryProvider>
      <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
        <TaskSnapshotContext value={{ tasks: [task], isLoadingTasks: false }}>
          {createMessageCardElement({
            message: {
              id: "created-message",
              role: "tool",
              content: "",
              timestamp: "2026-09-08T10:00:00.000Z",
              meta: {
                kind: "tool",
                partId: "p1",
                callId: "c1",
                tool: "odt_create_task",
                toolType: "generic",
                status: "completed",
                output: JSON.stringify({
                  task: createPublicTaskSummaryFixture({ id: task.id, title: task.title }),
                }),
              },
            },
          })}
        </TaskSnapshotContext>
      </ActiveWorkspaceContext>
    </QueryProvider>,
    { wrapper: RouterWithActivity },
  );
}

test("the task card opens and closes the real detail sheet without leaving chat", async () => {
  const url = window.location.href;
  const view = renderTaskCard();
  try {
    fireEvent.click(view.getByRole("button", { name: "Open task details" }));
    await waitFor(() => {
      expect(view.getByRole("button", { name: "Close" })).toBeDefined();
      expect(view.getAllByRole("heading", { name: task.title, level: 2 }).length).toBeGreaterThan(
        0,
      );
    });
    expect(window.location.href).toBe(url);
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("button", { name: "Close" })).toBeNull());
    expect(view.getByRole("button", { name: "Open task details" })).toBeDefined();
    expect(window.location.href).toBe(url);
  } finally {
    view.unmount();
  }
});

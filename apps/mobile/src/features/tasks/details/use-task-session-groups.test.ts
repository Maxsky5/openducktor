import "@openducktor/frontend-core/test-support/dom-environment";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { expect, mock, test } from "bun:test";
import type { TaskAgentSessions } from "@openducktor/contracts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import { unavailableAgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import { useTaskSessionGroups } from "./use-task-session-groups";

setupTestingLibraryFakeTimers();

test("shows the known task's saved sessions when the complete task list is unavailable", async () => {
  const workspace = workspaceRefFixture();
  const task = createTaskCardFixture();
  const listAll = mock(async () => {
    throw new Error("Complete task list unavailable");
  });
  const history = Promise.withResolvers<TaskAgentSessions[]>();
  const connection = createTestClientConnection({
    client: { tasksListAll: listAll, agentSessionsListForTasks: () => history.promise },
  });
  const sessions = createAgentSessionsStore(workspace.workspaceId);
  const state = {
    sessionReadModelLoadState: unavailableAgentSessionReadModelLoadState,
    workspaceSessionRecordsError: null,
    reloadSessionReadModel: () => {},
    getSessionFault: () => null,
  };
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(
      ClientConnectionProvider,
      { connection },
      createElement(
        AgentSessionsContext.Provider,
        { value: sessions },
        createElement(AgentSessionReadModelStateContext.Provider, { value: state }, children),
      ),
    );
  const view = renderHook(() => useTaskSessionGroups(workspace, task), { wrapper });

  try {
    expect(view.result.current.isLoadingHistory).toBe(true);
    expect(view.result.current.records).toBeUndefined();
    await act(async () => {
      history.resolve([
        {
          taskId: task.id,
          agentSessions: [
            {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: "saved-build",
              runtimeKind: "opencode",
              workingDirectory: "/wt/task",
              role: "build",
              startedAt: "2026-10-02T10:00:00.000Z",
              selectedModel: null,
            },
          ],
        },
      ]);
    });
    await waitFor(() => expect(view.result.current.isLoadingHistory).toBe(false));
    const { groups, historyError } = view.result.current;
    expect(groups.flatMap(({ rows }) => rows.map(({ label }) => label))).toEqual(["Builder #1"]);
    expect(historyError).toBeNull();
    expect(view.result.current.records).toHaveLength(1);
    expect(listAll).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    connection.queryClient.clear();
  }
});

import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import { describe, expect, test } from "bun:test";
import { waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import { agentSessionQueryKeys } from "@openducktor/frontend-core/queries/agent-sessions";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { withMockedToast } from "@/test-utils/mock-toast";
import { useTaskDetailsHistoricalSessions } from "./use-task-details-historical-sessions";
import { agentSessionRecordFixture } from "@openducktor/frontend-core/test-support/agent-session-record-fixture";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";

setupTestingLibraryFakeTimers();

const sessionFixture = agentSessionRecordFixture("external-1");

type HarnessProps = Parameters<typeof useTaskDetailsHistoricalSessions>[0];

const createHarness = (initialProps: HarnessProps, connection: ClientConnection) =>
  createHookHarness(useTaskDetailsHistoricalSessions, initialProps, {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(ClientConnectionProvider, { connection }, children),
  });

describe("useTaskDetailsHistoricalSessions", () => {
  test("returns the scoped session list for the task", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      agentSessionQueryKeys.list(workspaceRefFixture(), "task-1"),
      [sessionFixture],
    );
    const harness = createHarness(
      { workspaceId: "workspace-1", taskId: "task-1", enabled: true },
      connection,
    );

    try {
      await harness.mount();
      expect(harness.getLatest()).toEqual([sessionFixture]);
    } finally {
      await harness.unmount();
      connection.queryClient.clear();
    }
  });

  test("returns no records while disabled", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      agentSessionQueryKeys.list(workspaceRefFixture(), "task-1"),
      [sessionFixture],
    );
    const harness = createHarness(
      { workspaceId: "workspace-1", taskId: "task-1", enabled: false },
      connection,
    );

    try {
      await harness.mount();
      expect(harness.getLatest()).toEqual([]);

      await harness.update({
        workspaceId: "workspace-1",
        taskId: "task-1",
        enabled: true,
      });
      expect(harness.getLatest()).toEqual([sessionFixture]);
    } finally {
      await harness.unmount();
      connection.queryClient.clear();
    }
  });

  test("reports failures for different tasks separately", async () => {
    const connection = createTestClientConnection({
      client: {
        agentSessionsListForTasks: async () => {
          throw new Error("agent session list unavailable");
        },
      },
    });
    const harness = createHarness(
      {
        workspaceId: "workspace-1",
        taskId: "task-1",
        enabled: true,
      },
      connection,
    );

    try {
      await withMockedToast(async ({ toastErrorMock }) => {
        await harness.mount();
        await harness.run(() => {});
        await waitFor(() => {
          expect(toastErrorMock).toHaveBeenCalledTimes(1);
        });
        expect(toastErrorMock).toHaveBeenNthCalledWith(1, "Failed to load task session history", {
          id: "task-session-history-error:workspace-1:task-1",
          description: "agent session list unavailable",
        });

        await harness.update({
          workspaceId: "workspace-1",
          taskId: "task-2",
          enabled: true,
        });
        await waitFor(() => {
          expect(toastErrorMock).toHaveBeenCalledTimes(2);
        });
        expect(toastErrorMock).toHaveBeenNthCalledWith(2, "Failed to load task session history", {
          id: "task-session-history-error:workspace-1:task-2",
          description: "agent session list unavailable",
        });
      });
    } finally {
      await harness.unmount();
      connection.queryClient.clear();
    }
  });
});

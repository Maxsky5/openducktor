import { expect, jest, mock, test } from "bun:test";
import type { LocalImageReadResult } from "@openducktor/contracts";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, render } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { buildToolRunWindowRows, type ToolRunWindowRows } from "./agent-chat-tool-run-layout";
import { useTranscriptLocalImagesPrefetch } from "./use-transcript-local-images-prefetch";

setupTestingLibraryFakeTimers();

const buildTextOnlyWindowRows = (assistantText: string): ToolRunWindowRows => {
  const message: AgentChatMessage = {
    id: "assistant-1",
    role: "assistant",
    content: assistantText,
    timestamp: "2026-12-15T22:00:01.000Z",
  };
  return buildToolRunWindowRows([{ kind: "message", key: `row:${message.id}`, message }], []);
};

const buildWindowRows = (assistantText: string): ToolRunWindowRows => {
  const messages: AgentChatMessage[] = [
    {
      id: "tool-1",
      role: "tool",
      content: "Tool read",
      timestamp: "2026-12-15T22:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "part-1",
        callId: "call-1",
        tool: "view_image",
        toolType: "read",
        status: "completed",
        input: { path: "/repo/screens/slow.png" },
      },
    },
    {
      id: "assistant-1",
      role: "assistant",
      content: assistantText,
      timestamp: "2026-12-15T22:00:01.000Z",
    },
  ];
  const rows: AgentChatTranscriptRow[] = messages.map((message) => ({
    kind: "message",
    key: `row:${message.id}`,
    message,
  }));
  return buildToolRunWindowRows(rows, []);
};

function PrefetchProbe({
  windowRows,
  loadKey,
}: {
  windowRows: ToolRunWindowRows;
  loadKey: string;
}) {
  const { waiting } = useTranscriptLocalImagesPrefetch({
    windowRows,
    runnerId: TEST_RUNNER_ID,
    workingDirectory: "/repo",
    loadKey,
  });
  return <output>{waiting ? "waiting" : "ready"}</output>;
}

test("reveals the transcript at the 600 ms deadline even while streaming rebuilds rows", async () => {
  const pendingRead = Promise.withResolvers<LocalImageReadResult>();
  const localImageRead = mock(async () => pendingRead.promise);
  const connection = createTestClientConnection({
    client: { localImageRead },
  });

  const view = render(
    <QueryProvider connection={connection}>
      <PrefetchProbe windowRows={buildWindowRows("Checking screenshot")} loadKey="session-1" />
    </QueryProvider>,
  );

  try {
    expect(view.getByRole("status").textContent).toBe("waiting");

    await act(async () => {
      jest.advanceTimersByTime(250);
    });
    view.rerender(
      <QueryProvider connection={connection}>
        <PrefetchProbe windowRows={buildWindowRows("Checking screenshot...")} loadKey="session-1" />
      </QueryProvider>,
    );
    expect(view.getByRole("status").textContent).toBe("waiting");

    await act(async () => {
      jest.advanceTimersByTime(250);
    });
    view.rerender(
      <QueryProvider connection={connection}>
        <PrefetchProbe
          windowRows={buildWindowRows("Checking screenshot... still streaming")}
          loadKey="session-1"
        />
      </QueryProvider>,
    );
    expect(view.getByRole("status").textContent).toBe("waiting");

    await act(async () => {
      jest.advanceTimersByTime(100);
    });
    expect(view.getByRole("status").textContent).toBe("ready");
    expect(localImageRead).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    pendingRead.resolve({ mediaType: "image/png", bytesBase64: "AAAA", width: 100, height: 100 });
    await pendingRead.promise;
    connection.queryClient.clear();
  }
});

test("keeps an already-revealed transcript visible when a later streamed image arrives", async () => {
  const pendingRead = Promise.withResolvers<LocalImageReadResult>();
  const localImageRead = mock(async () => pendingRead.promise);
  const connection = createTestClientConnection({
    client: { localImageRead },
  });

  const view = render(
    <QueryProvider connection={connection}>
      <PrefetchProbe
        windowRows={buildTextOnlyWindowRows("Initial text-only reply")}
        loadKey="session-2"
      />
    </QueryProvider>,
  );

  try {
    expect(view.getByRole("status").textContent).toBe("ready");

    view.rerender(
      <QueryProvider connection={connection}>
        <PrefetchProbe windowRows={buildWindowRows("Added screenshot")} loadKey="session-2" />
      </QueryProvider>,
    );

    expect(view.getByRole("status").textContent).toBe("ready");
    expect(localImageRead).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    pendingRead.resolve({ mediaType: "image/png", bytesBase64: "AAAA", width: 100, height: 100 });
    await pendingRead.promise;
    connection.queryClient.clear();
  }
});

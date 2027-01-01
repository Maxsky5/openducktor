import { expect, jest, mock, test } from "bun:test";
import type { LocalImageReadResult } from "@openducktor/contracts";
import { createHostConnectionStore } from "@openducktor/frontend-core/connection/host-connection-state";
import { followHostConnection } from "@openducktor/frontend-core/connection/query-online-state";
import { refetchHostQueriesOnRecovery } from "@openducktor/frontend-core/recovery/state-recovery";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { HostUnreachableError } from "@openducktor/host-client";
import { act, render } from "@testing-library/react";
import { MarkdownLocalImage } from "@/components/ui/markdown-local-image";
import { LocalImageReadsEnabledContext } from "@/state/queries/local-images";
import type { ReactNode } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { buildToolRunWindowRows, type ToolRunWindowRows } from "./agent-chat-tool-run-layout";
import { useTranscriptLocalImagesPrefetch } from "./use-transcript-local-images-prefetch";

setupTestingLibraryFakeTimers();

/** Runs the promise steps before a read reaches the host. */
const flushReads = () =>
  act(async () => {
    jest.advanceTimersByTime(0);
  });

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

    await flushReads();
    expect(view.getByRole("status").textContent).toBe("ready");
    expect(localImageRead).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    pendingRead.resolve({ mediaType: "image/png", bytesBase64: "AAAA", width: 100, height: 100 });
    await pendingRead.promise;
    connection.queryClient.clear();
  }
});

/** One assistant row for each image, oldest first. */
const buildImageRows = (count: number, folder = "shots"): ToolRunWindowRows =>
  buildToolRunWindowRows(
    Array.from({ length: count }, (_, index) => {
      const message: AgentChatMessage = {
        id: `${folder}-${index}`,
        role: "assistant",
        content: `![Shot](/repo/${folder}/${index}.png)`,
        timestamp: "2026-12-15T22:00:00.000Z",
      };
      return { kind: "message", key: `row:${message.id}`, message };
    }),
    [],
  );

/** A host whose image reads stay open until the test settles them. */
const createImageHost = () => {
  const requested: string[] = [];
  const open = new Map<string, PromiseWithResolvers<LocalImageReadResult>>();
  const connection = createTestClientConnection({
    client: {
      localImageRead: async ({ path }, options) => {
        const read = Promise.withResolvers<LocalImageReadResult>();
        requested.push(path);
        open.set(path, read);
        options?.signal?.addEventListener("abort", () => {
          open.delete(path);
          read.reject(options.signal?.reason);
        });
        return read.promise;
      },
    },
  });
  // The app reads the runner list before it shows a chat.
  connection.queryClient.setQueryData(runnerQueryKeys.list, testRunnersList());
  const settle = (path: string, run: (read: PromiseWithResolvers<LocalImageReadResult>) => void) =>
    act(async () => {
      const read = open.get(path);
      if (!read) throw new Error(`No open read of ${path}`);
      open.delete(path);
      run(read);
      await read.promise.catch(() => {});
      jest.advanceTimersByTime(1);
    });
  return {
    connection,
    requested,
    openPaths: () => [...open.keys()],
    finish: (path: string) =>
      settle(path, (read) =>
        read.resolve({ mediaType: "image/png", bytesBase64: "AAAA", width: 100, height: 100 }),
      ),
    fail: (path: string, cause: Error = new Error("No such file")) =>
      settle(path, (read) => read.reject(cause)),
  };
};

const shots = (...indexes: number[]): string[] =>
  indexes.map((index) => `/repo/shots/${index}.png`);

test("only reads screenshot markers from browser tools", async () => {
  const host = createImageHost();
  const rows = ["bash", "odt_browser_screenshot"].map((tool): AgentChatTranscriptRow => ({
    kind: "message",
    key: tool,
    message: {
      id: tool,
      role: "tool",
      content: "",
      timestamp: "2026-12-15T22:00:00.000Z",
      meta: {
        kind: "tool",
        partId: tool,
        callId: tool,
        tool,
        toolType: tool === "bash" ? "bash" : "generic",
        status: "completed",
        output: `Saved to file:///repo/${tool}.png.`,
      },
    },
  }));
  const view = render(
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={buildToolRunWindowRows(rows, [])} loadKey="screenshots" />
    </QueryProvider>,
  );
  try {
    await flushReads();
    expect(host.requested).toEqual(["/repo/odt_browser_screenshot.png"]);
  } finally {
    view.unmount();
  }
});

test("reads the last rows at once from the newest, then earlier turns two at a time", async () => {
  const host = createImageHost();
  const view = render(
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={buildImageRows(30)} loadKey="session-3" />
    </QueryProvider>,
  );

  try {
    const lastRows = shots(...Array.from({ length: 20 }, (_, index) => 29 - index));
    expect(host.requested).toEqual(lastRows);
    act(() => jest.advanceTimersByTime(600));
    expect(view.getByRole("status").textContent).toBe("ready");
    for (const path of lastRows.slice(1)) await host.finish(path);
    expect(host.requested).toEqual(lastRows);

    await host.fail("/repo/shots/29.png");
    expect(host.openPaths()).toEqual(shots(9, 8));
    await host.finish("/repo/shots/9.png");
    expect(host.openPaths()).toEqual(shots(8, 7));
  } finally {
    view.unmount();
    host.connection.queryClient.clear();
  }
});

test("pausing a chat releases its background reads and stops the queue", async () => {
  const host = createImageHost();
  const rows = buildImageRows(30);
  const tree = (enabled: boolean) => (
    <QueryProvider connection={host.connection}>
      <LocalImageReadsEnabledContext value={enabled}>
        <PrefetchProbe windowRows={rows} loadKey="session" />
      </LocalImageReadsEnabledContext>
    </QueryProvider>
  );
  const view = render(tree(true));
  try {
    for (const path of host.openPaths()) await host.finish(path);
    expect(host.openPaths()).toEqual(shots(9, 8));
    view.rerender(tree(false));
    await flushReads();
    expect(host.openPaths()).toEqual([]);
    expect(host.requested).toHaveLength(22);
    view.rerender(tree(true));
    await flushReads();
    expect(host.openPaths()).toEqual(shots(9, 8));
  } finally {
    view.unmount();
    host.connection.queryClient.clear();
  }
});

test("a closed chat cancels its reads, and rows that stream in do not", async () => {
  const host = createImageHost();
  const tree = (rows: ToolRunWindowRows, loadKey: string) => (
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={rows} loadKey={loadKey} />
    </QueryProvider>
  );
  const view = render(tree(buildImageRows(3), "session-4"));

  try {
    view.rerender(tree(buildImageRows(3), "session-4"));
    await flushReads();
    expect(host.requested).toEqual(shots(2, 1, 0));
    expect(host.openPaths()).toEqual(shots(2, 1, 0));

    view.rerender(tree(buildImageRows(2, "next"), "session-5"));
    await flushReads();
    expect(host.openPaths()).toEqual(["/repo/next/1.png", "/repo/next/0.png"]);

    view.unmount();
    await flushReads();
    expect(host.openPaths()).toEqual([]);
  } finally {
    view.unmount();
    host.connection.queryClient.clear();
  }
});

test("a pane in the wait keeps its reads when another user of the same images leaves", async () => {
  const host = createImageHost();
  const rows = buildImageRows(2);
  const tree = (others: ReactNode) => (
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={rows} loadKey="pane-1" />
      {others}
    </QueryProvider>
  );
  const view = render(
    tree(
      <>
        <PrefetchProbe windowRows={rows} loadKey="pane-2" />
        <MarkdownLocalImage path="/repo/shots/0.png" runnerId={TEST_RUNNER_ID} alt="Shot" />
      </>,
    ),
  );

  try {
    view.rerender(tree(null));
    await flushReads();
    expect(view.getByRole("status").textContent).toBe("waiting");
    expect(host.requested).toEqual(shots(1, 0));
    expect(host.openPaths()).toEqual(shots(1, 0));

    await host.finish("/repo/shots/1.png");
    expect(view.getByRole("status").textContent).toBe("waiting");
    await host.finish("/repo/shots/0.png");
    expect(view.getByRole("status").textContent).toBe("ready");
  } finally {
    view.unmount();
    host.connection.queryClient.clear();
  }
});

test.each(["finish", "fail"] as const)(
  "reads all other earlier images after two mounted images %s first",
  async (outcome) => {
    const host = createImageHost();
    const rows = buildImageRows(30);
    const tree = (mounted: string[]) => (
      <QueryProvider connection={host.connection}>
        <PrefetchProbe windowRows={rows} loadKey="session-6" />
        {mounted.map((path) => (
          <MarkdownLocalImage key={path} path={path} runnerId={TEST_RUNNER_ID} alt="Shot" />
        ))}
      </QueryProvider>
    );
    const view = render(tree([]));

    try {
      for (let index = 29; index >= 10; index -= 1) await host.finish(`/repo/shots/${index}.png`);
      expect(host.openPaths()).toEqual(shots(9, 8));
      const mounted = shots(7, 6);
      view.rerender(tree(mounted));
      await flushReads();
      expect(host.openPaths()).toEqual(shots(9, 8, 7, 6));
      for (const path of mounted) await host[outcome](path);

      for (const index of [9, 8, 5, 4, 3, 2, 1, 0]) await host.finish(`/repo/shots/${index}.png`);
      expect(host.requested).toHaveLength(30);
      expect(new Set(host.requested).size).toBe(30);
      view.rerender(tree([]));
      const queries = host.connection.queryClient
        .getQueryCache()
        .findAll({ queryKey: ["local-image"] });
      expect(queries).toHaveLength(30);
      expect(queries.filter((query) => query.getObserversCount() > 0)).toEqual([]);
    } finally {
      view.unmount();
      host.connection.queryClient.clear();
    }
  },
);

/** Connects the queries to the state of a local host, as the shell connection does. */
const followLocalHost = (host: ReturnType<typeof createImageHost>) => {
  const { queryClient } = host.connection;
  const hostState = createHostConnectionStore();
  const releases = [
    followHostConnection(queryClient, hostState),
    refetchHostQueriesOnRecovery(hostState, queryClient),
  ];
  return {
    /** The transport reports the lost connection before the open reads fail. */
    lose: async () => {
      act(() => hostState.setState("reconnecting"));
      for (const path of host.openPaths()) {
        await host.fail(path, new HostUnreachableError(new TypeError("Failed to fetch")));
      }
    },
    reconnect: () =>
      act(async () => {
        hostState.setState("connected");
        // A lost read waits one second before it runs again.
        jest.advanceTimersByTime(1_000);
      }),
    release: () => {
      for (const release of releases) release();
    },
  };
};

test("reads the images of a lost connection again after the reconnect", async () => {
  const host = createImageHost();
  const localHost = followLocalHost(host);
  const rows = buildImageRows(21);
  const tree = (image: ReactNode) => (
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={rows} loadKey="session-7" />
      {image}
    </QueryProvider>
  );
  const view = render(tree(null));

  try {
    for (let index = 20; index >= 1; index -= 1) await host.finish(`/repo/shots/${index}.png`);
    expect(host.openPaths()).toEqual(shots(0));
    await localHost.lose();
    await localHost.reconnect();
    expect(host.openPaths()).toEqual(shots(0));
    await host.finish("/repo/shots/0.png");

    // The reader scrolls up to the image.
    view.rerender(
      tree(<MarkdownLocalImage path="/repo/shots/0.png" runnerId={TEST_RUNNER_ID} alt="Shot" />),
    );
    expect(view.getByAltText("Shot").getAttribute("src")).toMatch(/^blob:/);
  } finally {
    view.unmount();
    localHost.release();
    host.connection.queryClient.clear();
  }
});

test("a lost connection keeps the first-frame limit, and a closed chat reads nothing after it", async () => {
  const host = createImageHost();
  const localHost = followLocalHost(host);
  const view = render(
    <QueryProvider connection={host.connection}>
      <PrefetchProbe windowRows={buildImageRows(2)} loadKey="session-8" />
    </QueryProvider>,
  );

  try {
    await flushReads();
    await localHost.lose();
    act(() => jest.advanceTimersByTime(600));
    expect(view.getByRole("status").textContent).toBe("ready");

    view.unmount();
    await localHost.reconnect();
    expect(host.requested).toEqual(shots(1, 0));
  } finally {
    view.unmount();
    localHost.release();
    host.connection.queryClient.clear();
  }
});

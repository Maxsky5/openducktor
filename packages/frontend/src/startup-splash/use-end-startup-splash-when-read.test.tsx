import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { type ReactElement, useEffect, useState } from "react";
import { runtimeCatalogQueryKeys } from "@openducktor/frontend-core/queries/runtime-catalog";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createWorkspaceActivityObserverStub } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { QueryProvider } from "@/test-utils/query-provider";
import { dismissOpenDucktorStartupSplash } from "./runtime";
import { useEndStartupSplashWhenRead } from "./use-end-startup-splash-when-read";

type Read = { queryKey: readonly string[]; result: PromiseWithResolvers<string> };

const read = (...queryKey: string[]): Read => ({ queryKey, result: Promise.withResolvers() });

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let spies: Array<{ mockRestore: () => void }> = [];
let splash: HTMLElement;

const runFrameCallbacks = (): void => {
  const due = [...frames.values()];
  frames.clear();
  for (const callback of due) callback(0);
};
/** Flushes the query notifications and their renders, then paints one frame. */
const paintFrame = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    runFrameCallbacks();
  });
const paintFrames = async (): Promise<void> => {
  for (let frame = 0; frame < 4; frame += 1) await paintFrame();
};
const isLeaving = (): boolean => splash.classList.contains("odt-startup--leaving");

function Reader({ queryKey, result }: Read): ReactElement {
  const { status } = useQuery({ queryKey, queryFn: () => result.promise, retry: false });
  return <p>{status}</p>;
}

function Page({ reads, isLoading = false }: { reads: Read[]; isLoading?: boolean }): ReactElement {
  useEndStartupSplashWhenRead(isLoading);
  return (
    <>
      {reads.map((entry) => (
        <Reader key={entry.queryKey.join()} {...entry} />
      ))}
    </>
  );
}

const renderPage = (
  page: ReactElement,
  {
    activity = createWorkspaceActivityObserverStub(),
    connection = createTestClientConnection(),
  } = {},
) =>
  render(page, {
    wrapper: ({ children }) => (
      <QueryProvider connection={connection}>
        <WorkspaceActivityContext value={activity}>{children}</WorkspaceActivityContext>
      </QueryProvider>
    ),
  });

beforeEach(() => {
  frames.clear();
  spies = [
    spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(nextFrame, callback);
      return nextFrame++;
    }),
    spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => void frames.delete(id)),
  ];
  splash = document.createElement("div");
  splash.id = "openducktor-startup";
  document.body.append(splash);
  // The minimum time of the splash does not end in these tests.
  dismissOpenDucktorStartupSplash(() => () => {});
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  onlineManager.setOnline(true);
  splash.remove();
});

describe("useEndStartupSplashWhenRead", () => {
  test("ends the splash when the last first read is drawn", async () => {
    const tasks = read("tasks");
    const sessions = read("sessions");
    renderPage(<Page reads={[tasks, sessions]} />);

    tasks.result.resolve("tasks");
    await paintFrames();
    expect(isLeaving()).toBe(false);

    sessions.result.resolve("sessions");
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("waits while the page loads, also when no read runs", async () => {
    const { rerender } = renderPage(<Page reads={[]} isLoading />);

    await paintFrames();
    expect(isLeaving()).toBe(false);

    rerender(<Page reads={[]} />);
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("waits for the render of a read that ends between two frames", async () => {
    const connection = createTestClientConnection();
    renderPage(<Page reads={[read("tasks")]} />, { connection });
    await paintFrame();

    await act(async () => {
      connection.queryClient.setQueryData(["tasks"], "tasks");
      // The browser can run this frame before the timer that renders the read.
      runFrameCallbacks();
      expect(isLeaving()).toBe(false);
    });
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("ends the splash when a read fails", async () => {
    const tasks = read("tasks");
    renderPage(<Page reads={[tasks]} />);

    tasks.result.reject(new Error("The task store is not available."));
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("waits for the first live status of each workspace", async () => {
    const waiting = createWorkspaceActivityObserverStub({}, { alpha: { kind: "unknown" } });
    const arrived = createWorkspaceActivityObserverStub(
      {},
      { alpha: { kind: "ready", sessions: new Map(), faults: new Map() } },
    );
    let live = waiting.getSessionLiveSnapshot();
    let publish = (): void => {};
    renderPage(<Page reads={[]} />, {
      activity: {
        ...waiting,
        getSessionLiveSnapshot: () => live,
        subscribe: (listener) => {
          publish = listener;
          return () => {};
        },
      },
    });

    await paintFrames();
    expect(isLeaving()).toBe(false);

    live = arrived.getSessionLiveSnapshot();
    publish();
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("does not wait for a runtime catalog", async () => {
    const tasks = read("tasks");
    renderPage(<Page reads={[tasks, read(...runtimeCatalogQueryKeys.allCatalogs)]} />);

    tasks.result.resolve("tasks");
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("waits for a read that starts one frame after the render", async () => {
    const sessions = read("sessions");
    function LatePage(): ReactElement {
      const [reads, setReads] = useState<Read[]>([]);
      useEffect(() => {
        requestAnimationFrame(() => setReads([sessions]));
      }, []);
      return <Page reads={reads} />;
    }
    renderPage(<LatePage />);

    await paintFrames();
    expect(isLeaving()).toBe(false);

    sessions.result.resolve("sessions");
    await paintFrames();
    expect(isLeaving()).toBe(true);
  });

  test("keeps the splash for a read that waits for the host", async () => {
    onlineManager.setOnline(false);
    renderPage(<Page reads={[read("tasks")]} />);

    await paintFrames();
    expect(isLeaving()).toBe(false);
  });

  test("stops when the page leaves before its reads end", async () => {
    const tasks = read("tasks");
    const { unmount } = renderPage(<Page reads={[tasks]} />);
    await paintFrame();

    unmount();
    tasks.result.resolve("tasks");
    await paintFrames();
    expect(isLeaving()).toBe(false);
  });
});

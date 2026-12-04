import { expect, test } from "bun:test";
import { HostInvokeError } from "@openducktor/host-client";
import { RemoteReplyTooLargeError, remoteError } from "@openducktor/host-client/remote";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createHostConnectionStore } from "../connection/host-connection-state";
import { refetchHostQueriesOnRecovery, synchronizeConnectionState } from "./state-recovery";

test("host recovery refetches active host reads and skips reads marked to skip it", async () => {
  const queryClient = new QueryClient();
  const reads = { host: 0, device: 0 };
  const observe = (key: "host" | "device") =>
    new QueryObserver(queryClient, {
      queryKey: [key],
      queryFn: async () => ++reads[key],
      staleTime: Infinity,
      ...(key === "device" && { meta: { skipHostRecovery: true as const } }),
    }).subscribe(() => {});
  const stops = [observe("host"), observe("device")];
  try {
    await queryClient.refetchQueries();
    expect(reads).toEqual({ host: 1, device: 1 });

    await synchronizeConnectionState(queryClient, [], true, {
      hostChanged: false,
      missedEventNames: [],
    });

    expect(reads).toEqual({ host: 2, device: 1 });
    expect(queryClient.getQueryState(["device"])?.isInvalidated).toBe(false);
  } finally {
    for (const stop of stops) stop();
    queryClient.clear();
  }
});

test.each([false, true])("recovery replaces a waiting read (listener: %s)", async (refresh) => {
  const queryClient = new QueryClient();
  const queryKey = ["first-read"];
  let calls = 0;
  let releaseWaitingRead = (): void => {};
  const stop = new QueryObserver(queryClient, {
    queryKey,
    queryFn: () => {
      calls += 1;
      // The first read started while the host was away, so it waits for the end of recovery.
      if (calls === 1)
        return new Promise<string>((resolve) => {
          releaseWaitingRead = () => resolve("late");
        });
      return Promise.resolve("recovered");
    },
    staleTime: Infinity,
  }).subscribe(() => {});
  const listeners = refresh ? [() => queryClient.invalidateQueries({ queryKey })] : [];
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const recovery = synchronizeConnectionState(queryClient, listeners, true, {
      hostChanged: false,
      missedEventNames: [],
    });
    await Promise.race([
      recovery,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Recovery is waiting for the first read.")),
          250,
        );
      }),
    ]);

    expect(queryClient.getQueryData(queryKey)).toBe("recovered");
  } finally {
    clearTimeout(timeout);
    releaseWaitingRead();
    stop();
    queryClient.clear();
  }
});

const observeFailing = (queryClient: QueryClient, error: Error) =>
  new QueryObserver(queryClient, {
    queryKey: ["failing"],
    queryFn: async (): Promise<number> => {
      throw error;
    },
    retry: false,
    staleTime: Infinity,
  }).subscribe(() => {});

test("a host error of one read leaves the recovery to that read's view", async () => {
  const queryClient = new QueryClient();
  const stop = observeFailing(queryClient, new HostInvokeError("The runtime is starting.", null));
  try {
    await expect(
      synchronizeConnectionState(queryClient, [], true, {
        hostChanged: false,
        missedEventNames: [],
      }),
    ).resolves.toBeUndefined();
    expect(queryClient.getQueryState(["failing"])?.status).toBe("error");
  } finally {
    stop();
    queryClient.clear();
  }
});

test("a reply that is too large leaves the recovery to that read's view", async () => {
  const queryClient = new QueryClient();
  const stop = observeFailing(queryClient, new RemoteReplyTooLargeError(32 * 1024 * 1024));
  try {
    await expect(
      synchronizeConnectionState(queryClient, [], true, {
        hostChanged: false,
        missedEventNames: [],
      }),
    ).resolves.toBeUndefined();
    expect(queryClient.getQueryState(["failing"])?.status).toBe("error");
  } finally {
    stop();
    queryClient.clear();
  }
});

test("a lost connection during a recovery read fails the recovery", async () => {
  const queryClient = new QueryClient();
  const lost = remoteError("transport_failure", "The socket closed.", "Reconnect.");
  const stop = observeFailing(queryClient, lost);
  try {
    await expect(
      synchronizeConnectionState(queryClient, [], true, {
        hostChanged: false,
        missedEventNames: [],
      }),
    ).rejects.toBe(lost);
  } finally {
    stop();
    queryClient.clear();
  }
});

test("a return to connected refetches active host reads until the watch stops", async () => {
  const queryClient = new QueryClient();
  const connection = createHostConnectionStore();
  const reads = { host: 0, device: 0 };
  const observe = (key: "host" | "device") =>
    new QueryObserver(queryClient, {
      queryKey: [key],
      queryFn: async () => ++reads[key],
      staleTime: Infinity,
      ...(key === "device" && { meta: { skipHostRecovery: true as const } }),
    }).subscribe(() => {});
  const stops = [observe("host"), observe("device")];
  const stopRecovery = refetchHostQueriesOnRecovery(connection, queryClient);
  try {
    await queryClient.refetchQueries();
    expect(reads).toEqual({ host: 1, device: 1 });

    connection.setState("reconnecting");
    expect(reads).toEqual({ host: 1, device: 1 });

    connection.setState("connected");
    await queryClient.getQueryCache().find({ queryKey: ["host"] })?.promise;
    expect(reads).toEqual({ host: 2, device: 1 });

    stopRecovery();
    connection.setState("reconnecting");
    connection.setState("connected");
    expect(queryClient.getQueryState(["host"])?.isInvalidated).toBe(false);
    expect(reads).toEqual({ host: 2, device: 1 });
  } finally {
    stopRecovery();
    for (const stop of stops) stop();
    queryClient.clear();
  }
});

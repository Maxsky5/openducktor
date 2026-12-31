import { expect, test } from "bun:test";
import { HostInvokeError } from "@openducktor/host-client";
import { RemoteReplyTooLargeError, remoteError } from "@openducktor/host-client/remote";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createHostConnectionStore } from "../connection/host-connection-state";
import { refetchHostQueriesOnRecovery, synchronizeConnectionState } from "./state-recovery";

const observeReads = (queryClient: QueryClient, reads: { host: number; device: number }) =>
  (["host", "device"] as const).map((key) =>
    new QueryObserver(queryClient, {
      queryKey: [key],
      queryFn: async () => ++reads[key],
      staleTime: Infinity,
      ...(key === "device" && { meta: { skipHostRecovery: true as const } }),
    }).subscribe(() => {}),
  );

test("host recovery refetches active host reads and skips reads marked to skip it", async () => {
  const queryClient = new QueryClient();
  const reads = { host: 0, device: 0 };
  const stops = observeReads(queryClient, reads);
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
    expect(calls).toBe(2);
  } finally {
    clearTimeout(timeout);
    releaseWaitingRead();
    stop();
    queryClient.clear();
  }
});

test("recovery still reads a locally patched query and a query invalidated after a full read", async () => {
  const client = new QueryClient();
  const reads = { host: 0, device: 0 };
  const stops = observeReads(client, reads);
  try {
    await client.refetchQueries();
    await synchronizeConnectionState(
      client,
      [],
      true,
      { hostChanged: false, missedEventNames: [] },
      async () => {
        client.setQueryData(["host"], 999);
      },
    );
    expect(client.getQueryData(["host"])).toBe(2);
    await synchronizeConnectionState(
      client,
      [() => client.invalidateQueries({ queryKey: ["host"], refetchType: "none" })],
      true,
      { hostChanged: false, missedEventNames: [] },
      () => client.refetchQueries({ queryKey: ["host"] }),
    );
    expect(client.getQueryData(["host"])).toBe(4);
  } finally {
    for (const stop of stops) stop();
    client.clear();
  }
});

test("invalidation during a snapshot makes its pending response insufficient for recovery", async () => {
  const client = new QueryClient();
  const key = ["board"];
  const before = Promise.withResolvers<string>();
  let reads = 0;
  const stop = new QueryObserver(client, {
    queryKey: key,
    initialData: "cached",
    staleTime: Infinity,
    queryFn: async () => (++reads === 1 ? before.promise : "current"),
  }).subscribe(() => {});
  try {
    await synchronizeConnectionState(
      client,
      [],
      true,
      { hostChanged: false, missedEventNames: [] },
      async () => {
        const reading = client.refetchQueries({ queryKey: key });
        await client.invalidateQueries({ queryKey: key, refetchType: "none" });
        before.resolve("before the change");
        await reading;
      },
    );
    expect(client.getQueryData(key)).toBe("current");
  } finally {
    stop();
    client.clear();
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

test.each([
  ["a host error of one read", new HostInvokeError("The runtime is starting.", null)],
  ["a reply that is too large", new RemoteReplyTooLargeError(32 * 1024 * 1024)],
])("%s leaves the recovery to that read's view", async (_name, error) => {
  const queryClient = new QueryClient();
  const stop = observeFailing(queryClient, error);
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
  const stops = observeReads(queryClient, reads);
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

test("recovery waits for a catalog invalidated while other reads finish", async () => {
  const client = new QueryClient();
  const started = Promise.withResolvers<void>();
  const blocking = Promise.withResolvers<string>();
  const catalog = Promise.withResolvers<string>();
  let reads = 0;
  let admitted = false;
  const observe = (key: string, queryFn: () => Promise<string>) =>
    new QueryObserver(client, {
      queryKey: [key],
      queryFn,
      initialData: "cached",
      staleTime: Infinity,
    }).subscribe(() => {});
  const stopCatalog = observe("catalog", () => {
    reads++;
    return catalog.promise;
  });
  const stopOther = observe("other", () => {
    started.resolve();
    return blocking.promise;
  });
  try {
    const recovery = synchronizeConnectionState(
      client,
      [],
      false,
      { hostChanged: false, missedEventNames: [] },
      undefined,
      ["catalog"],
    ).then(() => {
      admitted = true;
    });
    await started.promise;
    void client.invalidateQueries({ queryKey: ["catalog"] });
    blocking.resolve("done");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(admitted).toBe(false);
    expect(reads).toBe(2);
    catalog.resolve("current");
    await recovery;
    expect(client.getQueryData(["catalog"])).toBe("current");
  } finally {
    catalog.resolve("current");
    stopCatalog();
    stopOther();
    client.clear();
  }
});

import { expect, test } from "bun:test";
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import { agentSessionContextQueryKeys } from "./agent-session-context";
import { agentSessionHistoryQueryKeys } from "./agent-session-history";
import { agentSessionTodosQueryKeys } from "./agent-session-todos";
import { checksQueryKeys } from "./checks";
import { runtimeCatalogQueryKeys } from "./runtime-catalog";
import {
  invalidateRuntimeProfileQueries,
  refetchFailedRuntimeQueries,
} from "./runtime-query-invalidation";
import { workspaceSessionExternalQueryOptions } from "./workspace-session-import";

const session = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  externalSessionId: "session",
} as const;
const repoCatalogKey = runtimeCatalogQueryKeys.catalog(session);
const workProfile = { ...session, runtimeProfileId: "opencode:work" };
const otherWorkspace = { ...session, workspaceId: "workspace-2", workingDirectory: "/other/wt" };
const otherWorkspaceCatalogKey = runtimeCatalogQueryKeys.catalog(otherWorkspace);
const todosKey = agentSessionTodosQueryKeys.todos(session);
const checksKey = checksQueryKeys.taskStore(session);

test("stopping a profile cancels its reads across workspaces on that runner only", async () => {
  const client = new QueryClient();
  const remote = { ...session, runnerId: crypto.randomUUID() };
  const catalogRequestId = crypto.randomUUID();
  const importKey = (runnerId: string, runtimeProfileId?: string) =>
    workspaceSessionExternalQueryOptions({
      workspaceId: session.workspaceId,
      runtimeKind: session.runtimeKind,
      runnerId,
      runtimeProfileId,
      catalogRequestId,
      search: "",
      pageSize: 50,
    }).queryKey;
  const affected = [
    todosKey,
    agentSessionHistoryQueryKeys.history({
      ...otherWorkspace,
      runtimePolicy: { kind: "opencode" },
    }),
    agentSessionContextQueryKeys.usage(session),
    repoCatalogKey,
    otherWorkspaceCatalogKey,
    importKey(session.runnerId),
  ];
  const unaffected = [
    runtimeCatalogQueryKeys.catalog(remote),
    agentSessionTodosQueryKeys.todos(remote),
    importKey(remote.runnerId),
    runtimeCatalogQueryKeys.catalog(workProfile),
    importKey(workProfile.runnerId, workProfile.runtimeProfileId),
    agentSessionTodosQueryKeys.todos({ ...session, runtimeKind: "codex" }),
    runtimeCatalogQueryKeys.repoFileSearch(session, "file"),
    checksKey,
  ];
  for (const key of [...affected, ...unaffected]) client.setQueryData(key, ["cached"]);
  const oldRead = Promise.withResolvers<string[]>();
  const pending = client.fetchQuery({ queryKey: todosKey, queryFn: () => oldRead.promise });
  await invalidateRuntimeProfileQueries(client, "opencode", "opencode", "stopped", TEST_RUNNER_ID);
  oldRead.resolve(["obsolete"]);

  expect(await pending).toEqual(["cached"]);
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of unaffected) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  client.clear();
});

test("a named profile keeps its mounted catalog until it becomes ready", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const queryKey = runtimeCatalogQueryKeys.catalog(workProfile);
  client.setQueryData(queryKey, ["cached"]);
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: async () => ["replacement"],
  });
  const unsubscribe = observer.subscribe(() => {});
  const setState = (state: "stopped" | "ready") =>
    invalidateRuntimeProfileQueries(
      client,
      "opencode",
      workProfile.runtimeProfileId,
      state,
      TEST_RUNNER_ID,
    );
  try {
    await setState("stopped");
    expect(observer.getCurrentResult().data).toEqual(["cached"]);
    await setState("ready");
    expect(observer.getCurrentResult().data).toEqual(["replacement"]);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("a return reads again only the shown runtime reads that failed", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const reads = { catalog: 0, todos: 0, checks: 0, hidden: 0 };
  const observe = (queryKey: QueryKey, read: keyof typeof reads, fails: () => boolean) => {
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: async () => {
        reads[read] += 1;
        if (fails()) throw new Error(`${read} unavailable`);
        return [read];
      },
      staleTime: Infinity,
    });
    return observer.subscribe(() => {});
  };
  let failing = true;
  const unsubscribes = [
    observe(repoCatalogKey, "catalog", () => false),
    observe(todosKey, "todos", () => failing),
    observe(checksKey, "checks", () => failing),
  ];
  // A failed read without a view stays as it is.
  await client.prefetchQuery({
    queryKey: otherWorkspaceCatalogKey,
    queryFn: async () => {
      reads.hidden += 1;
      throw new Error("hidden unavailable");
    },
  });

  try {
    await waitForExpectation(() => expect(client.getQueryState(todosKey)?.status).toBe("error"));
    await waitForExpectation(() => expect(client.getQueryState(checksKey)?.status).toBe("error"));
    failing = false;

    await refetchFailedRuntimeQueries(client);

    expect(reads).toEqual({ catalog: 1, todos: 2, checks: 1, hidden: 1 });
    expect(client.getQueryState(todosKey)?.error).toBeNull();
    expect(client.getQueryData(todosKey)).toEqual(["todos"]);
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
    client.clear();
  }
});

test("a runtime read that runs at a return or a wake and then fails reads again", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sleepingRead = Promise.withResolvers<string[]>();
  let reads = 0;
  const observer = new QueryObserver(client, {
    queryKey: todosKey,
    queryFn: () => {
      reads += 1;
      return reads === 1 ? sleepingRead.promise : Promise.resolve(["after wake"]);
    },
    staleTime: Infinity,
  });
  const unsubscribe = observer.subscribe(() => {});

  try {
    await waitForExpectation(() => expect(reads).toBe(1));
    const wake = refetchFailedRuntimeQueries(client);
    // The read that ran during sleep times out after the wake.
    sleepingRead.reject(new Error("timed out"));
    await wake;

    expect(reads).toBe(2);
    expect(client.getQueryState(todosKey)?.error).toBeNull();
    expect(client.getQueryData(todosKey)).toEqual(["after wake"]);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("a slow running runtime read does not delay the re-read of another failed read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const catalogRead = Promise.withResolvers<string[]>();
  let todosReads = 0;
  const unsubscribes = [
    new QueryObserver(client, {
      queryKey: repoCatalogKey,
      queryFn: () => catalogRead.promise,
    }).subscribe(() => {}),
    new QueryObserver(client, {
      queryKey: todosKey,
      queryFn: async () => {
        todosReads += 1;
        if (todosReads === 1) throw new Error("todos unavailable");
        return ["todos"];
      },
    }).subscribe(() => {}),
  ];

  try {
    await waitForExpectation(() => expect(client.getQueryState(todosKey)?.status).toBe("error"));
    const refetch = refetchFailedRuntimeQueries(client);

    await waitForExpectation(() => expect(client.getQueryData(todosKey)).toEqual(["todos"]));
    expect(client.getQueryState(repoCatalogKey)?.fetchStatus).toBe("fetching");
    catalogRead.resolve(["catalog"]);
    await refetch;
  } finally {
    for (const unsubscribe of unsubscribes) unsubscribe();
    client.clear();
  }
});

test("a catalog read that returned a failed surface reads again", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let reads = 0;
  const unsubscribe = new QueryObserver(client, {
    queryKey: repoCatalogKey,
    queryFn: async () => {
      reads += 1;
      return reads === 1
        ? { models: { status: "failed", message: "Models did not load." } }
        : { models: { status: "available", catalog: { models: [], defaultModelsByProvider: {} } } };
    },
    staleTime: Infinity,
  }).subscribe(() => {});

  try {
    await waitForExpectation(() => expect(reads).toBe(1));
    await waitForExpectation(() =>
      expect(client.getQueryState(repoCatalogKey)?.fetchStatus).toBe("idle"),
    );

    await refetchFailedRuntimeQueries(client);

    expect(reads).toBe(2);
    expect(client.getQueryData(repoCatalogKey)).toMatchObject({ models: { status: "available" } });
  } finally {
    unsubscribe();
    client.clear();
  }
});

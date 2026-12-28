import { describe, expect, mock, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSkillCatalog,
  AgentSlashCommandCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { QueryClient, QueryObserver, skipToken } from "@tanstack/react-query";
import { SKIPPED_QUERY_KEY_SEGMENT } from "./skipped-query";
import {
  type CachedRuntimeCatalog,
  invalidateReportedRuntimeCatalog,
  RUNTIME_CATALOG_STALE_TIME_MS,
  runtimeCatalogStaleTime,
  showPartialRuntimeCatalog,
  repoRuntimeFileSearchQueryOptions,
  resolveRuntimeCatalogSurface,
  resolveRuntimeModelCatalogSurface,
  retryRuntimeCatalog,
  runtimeCatalogQueryKeys,
  runtimeCatalogQueryOptions,
  skippedRuntimeCatalogQueryOptions,
} from "./runtime-catalog";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const workingDirectoryRefFixture: RuntimeWorkingDirectoryRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
};

const modelCatalogFixture: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [],
  profiles: [],
  defaultModelsByProvider: {},
};

const slashCommandCatalogFixture: AgentSlashCommandCatalog = {
  commands: [],
};

const skillCatalogFixture: AgentSkillCatalog = {
  skills: [],
};

const runtimeCatalogFixture: AgentRuntimeCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: { status: "available", catalog: modelCatalogFixture },
  slashCommands: { status: "available", catalog: slashCommandCatalogFixture },
  skills: { status: "available", catalog: skillCatalogFixture },
};

const fileSearchFixture: AgentFileSearchResult = {
  id: "src/index.ts",
  path: "src/index.ts",
  name: "index.ts",
  kind: "code",
};

describe("runtime catalog queries", () => {
  test("keeps a complete catalog fresh for thirty minutes, and a partial one never", () => {
    expect(RUNTIME_CATALOG_STALE_TIME_MS).toBe(30 * 60_000);
    const staleTime = (data: CachedRuntimeCatalog | undefined) =>
      runtimeCatalogStaleTime({ state: { data } });
    expect(staleTime(runtimeCatalogFixture)).toBe(RUNTIME_CATALOG_STALE_TIME_MS);
    expect(staleTime({ ...runtimeCatalogFixture, mcpPromptsPending: true })).toBe(0);
  });

  test("keys the combined catalog read by repo path, runtime kind, runtime profile, and working directory", () => {
    expect(runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture)).toEqual([
      "runtime-catalog",
      "catalog",
      "workspace-1",
      TEST_RUNNER_ID,
      "opencode",
      "opencode",
      "/repo/worktree",
    ]);
  });

  test("scopes invalidation to one runtime directory or to every directory of a runtime", () => {
    expect(
      runtimeCatalogQueryKeys.runtimeCatalogScope({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      }),
    ).toEqual([
      "runtime-catalog",
      "catalog",
      "workspace-1",
      TEST_RUNNER_ID,
      "opencode",
      "opencode",
      "/repo/worktree",
    ]);
    expect(
      runtimeCatalogQueryKeys.runtimeCatalogScope({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
      }),
    ).toEqual(["runtime-catalog", "catalog", "workspace-1", TEST_RUNNER_ID, "opencode"]);
    expect(runtimeCatalogQueryKeys.repoCatalogScope("workspace-1")).toEqual([
      "runtime-catalog",
      "catalog",
      "workspace-1",
    ]);
  });

  test("loads the combined catalog once for a runtime working directory", async () => {
    const queryClient = new QueryClient();
    const loadCatalog = mock(async () => runtimeCatalogFixture);

    const catalog = await queryClient.fetchQuery(
      runtimeCatalogQueryOptions(workingDirectoryRefFixture, loadCatalog),
    );

    expect(catalog).toBe(runtimeCatalogFixture);
    expect(loadCatalog).toHaveBeenCalledWith(workingDirectoryRefFixture);
  });

  test("projects an available surface", () => {
    expect(resolveRuntimeCatalogSurface(runtimeCatalogFixture.models, null)).toEqual({
      catalog: modelCatalogFixture,
      error: null,
    });
  });

  test("projects a failed surface message", () => {
    expect(
      resolveRuntimeCatalogSurface(
        { status: "failed", message: "Claude could not load skill catalog." },
        null,
      ),
    ).toEqual({ catalog: null, error: "Claude could not load skill catalog." });
  });

  test("drops a retained surface whenever the query has an error", () => {
    expect(
      resolveRuntimeCatalogSurface(runtimeCatalogFixture.models, new Error("Refetch failed.")),
    ).toEqual({ catalog: null, error: "Refetch failed." });
  });

  test("uses the query error when the whole catalog request failed", () => {
    expect(resolveRuntimeCatalogSurface(undefined, new Error("Runtime is unavailable."))).toEqual({
      catalog: null,
      error: "Runtime is unavailable.",
    });
  });

  test("reports no error for a surface the runtime does not support", () => {
    expect(resolveRuntimeCatalogSurface(undefined, null)).toEqual({
      catalog: null,
      error: null,
    });
  });

  test("searches files only for a concrete runtime working-directory ref", async () => {
    const queryClient = new QueryClient();
    const searchFiles = mock(async () => [fileSearchFixture]);

    const results = await queryClient.fetchQuery(
      repoRuntimeFileSearchQueryOptions(workingDirectoryRefFixture, "index", searchFiles),
    );

    expect(results).toEqual([fileSearchFixture]);
    expect(searchFiles).toHaveBeenCalledWith(workingDirectoryRefFixture, "index");
  });

  test("keeps the skipped catalog read on a dedicated skipToken key", () => {
    const skippedOptions = skippedRuntimeCatalogQueryOptions();
    const liveKeys = [
      runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture),
      runtimeCatalogQueryKeys.runtimeCatalogScope({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
      }),
      runtimeCatalogQueryKeys.repoFileSearch(workingDirectoryRefFixture, "index"),
    ];

    expect(skippedOptions.queryFn).toBe(skipToken);
    expect(skippedOptions.queryKey[1]).toBe(SKIPPED_QUERY_KEY_SEGMENT);
    for (const key of liveKeys) {
      expect(key[1]).not.toBe(SKIPPED_QUERY_KEY_SEGMENT);
    }
  });

  test("reloads the complete catalog when a surface retry runs", async () => {
    const queryClient = new QueryClient();
    const queryKey = runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture);
    queryClient.setQueryData(queryKey, runtimeCatalogFixture);
    const refreshedCatalog: AgentRuntimeCatalog = {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      models: { status: "available", catalog: modelCatalogFixture },
      slashCommands: { status: "available", catalog: slashCommandCatalogFixture },
      skills: { status: "available", catalog: skillCatalogFixture },
    };
    const loadCatalog = mock(async () => refreshedCatalog);

    await retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });

    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(loadCatalog).toHaveBeenCalledWith(workingDirectoryRefFixture);
    expect(queryClient.getQueryData<AgentRuntimeCatalog>(queryKey)).toEqual(refreshedCatalog);
  });

  test("replaces an invalidated entry with the new runtime catalog and clears invalidation", async () => {
    const queryClient = new QueryClient();
    const queryKey = runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture);
    const oldModelCatalog: AgentModelCatalog = {
      ...modelCatalogFixture,
      models: [],
      defaultModelsByProvider: { old: "old-model" },
    };
    queryClient.setQueryData(queryKey, {
      ...runtimeCatalogFixture,
      models: { status: "available", catalog: oldModelCatalog },
    });
    await queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
    const loadCatalog = mock(async () => runtimeCatalogFixture);

    await retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });

    const state = queryClient.getQueryState(queryKey);
    expect(loadCatalog).toHaveBeenCalledWith(workingDirectoryRefFixture);
    expect(state?.isInvalidated).toBe(false);
    expect(state?.status).toBe("success");
    expect(queryClient.getQueryData<AgentRuntimeCatalog>(queryKey)).toEqual(runtimeCatalogFixture);
  });

  test("reads the combined catalog when no entry exists to replace", async () => {
    const queryClient = new QueryClient();
    const loadCatalog = mock(async () => runtimeCatalogFixture);

    await retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });

    expect(loadCatalog).toHaveBeenCalledWith(workingDirectoryRefFixture);
    expect(
      queryClient.getQueryData<AgentRuntimeCatalog>(
        runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture),
      ),
    ).toBe(runtimeCatalogFixture);
  });

  test("keeps a whole-request retry failure in the query error path", async () => {
    const queryClient = new QueryClient();
    const queryKey = runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture);
    queryClient.setQueryData(queryKey, runtimeCatalogFixture);
    const loadCatalog = mock(async () => {
      throw new Error("The runtime changed during this read. Reload the runtime data.");
    });

    await retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });

    const state = queryClient.getQueryState(queryKey);
    expect(state?.status).toBe("error");
    expect(state?.error).toEqual(
      new Error("The runtime changed during this read. Reload the runtime data."),
    );
    const retainedCatalog = queryClient.getQueryData<AgentRuntimeCatalog>(queryKey);
    expect(retainedCatalog).toEqual(runtimeCatalogFixture);
    expect(resolveRuntimeCatalogSurface(retainedCatalog?.models, state?.error)).toEqual({
      catalog: null,
      error: "The runtime changed during this read. Reload the runtime data.",
    });
  });

  test("keeps the catalog hidden while a retry after a failure is in flight", async () => {
    const queryClient = new QueryClient();
    const queryKey = runtimeCatalogQueryKeys.catalog(workingDirectoryRefFixture);
    queryClient.setQueryData(queryKey, runtimeCatalogFixture);
    let rejectRetry: ((reason: Error) => void) | undefined;
    const pendingRetry = new Promise<AgentRuntimeCatalog>((_resolve, reject) => {
      rejectRetry = reject;
    });
    const requests = [Promise.reject(new Error("Runtime is unavailable.")), pendingRetry];
    const loadCatalog = mock(() => {
      const request = requests.shift();
      if (!request) {
        throw new Error("unexpected model catalog request");
      }
      return request;
    });

    await retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });
    expect(queryClient.getQueryState(queryKey)?.status).toBe("error");

    const retryPromise = retryRuntimeCatalog({
      queryClient,
      runtimeRef: workingDirectoryRefFixture,
      loadRuntimeCatalog: loadCatalog,
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (queryClient.getQueryState(queryKey)?.fetchStatus === "fetching") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
    }

    const inFlightState = queryClient.getQueryState(queryKey);
    expect(inFlightState?.fetchStatus).toBe("fetching");
    expect(
      resolveRuntimeCatalogSurface(
        queryClient.getQueryData<AgentRuntimeCatalog>(queryKey)?.models,
        inFlightState?.error,
      ),
    ).toEqual({ catalog: null, error: "Runtime is unavailable." });

    rejectRetry?.(new Error("Runtime is unavailable."));
    await retryPromise;
  });
});

describe("partial runtime catalog", () => {
  const skill = (name: string) => ({ id: name, name, path: name, title: name });
  const catalogWith = (...names: string[]): AgentRuntimeCatalog => ({
    ...runtimeCatalogFixture,
    skills: { status: "available", catalog: { skills: names.map(skill) } },
  });
  const partial = catalogWith("review");
  const complete = catalogWith("review", "docs:ask (MCP)");
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** A view of the catalog. A test ends each read by hand. */
  const setup = () => {
    const queryClient = new QueryClient();
    const reads: PromiseWithResolvers<AgentRuntimeCatalog>[] = [];
    const options = runtimeCatalogQueryOptions(workingDirectoryRefFixture, () => {
      const read = Promise.withResolvers<AgentRuntimeCatalog>();
      reads.push(read);
      return read.promise;
    });
    const view = () => new QueryObserver(queryClient, options).subscribe(() => {});
    const show = () => showPartialRuntimeCatalog(queryClient, workingDirectoryRefFixture, partial);
    const state = () => queryClient.getQueryState<CachedRuntimeCatalog>(options.queryKey);
    return { queryClient, reads, view, show, state };
  };

  test("shows during the first read, and the answer replaces it", async () => {
    const { reads, view, show, state } = setup();
    const close = view();
    show();
    expect(state()).toMatchObject({
      data: { ...partial, mcpPromptsPending: true },
      fetchStatus: "fetching",
    });
    reads[0]?.resolve(complete);
    await settle();
    expect(state()?.data).toEqual(complete);
    expect(reads).toHaveLength(1);
    close();
  });

  test("never replaces a complete catalog or fills a catalog that nobody reads", async () => {
    const { queryClient, reads, view, show, state } = setup();
    show();
    expect(state()).toBeUndefined();
    const close = view();
    reads[0]?.resolve(complete);
    await settle();
    show();
    expect(state()?.data).toEqual(complete);
    void queryClient.invalidateQueries();
    show();
    expect(state()?.data).toEqual(complete);
    reads[1]?.reject(new Error("The read failed."));
    await settle();
    show();
    expect(state()?.data).toEqual(complete);
    close();
  });

  test("a report of a live session does not delay the complete catalog", async () => {
    const { queryClient, reads, view, show, state } = setup();
    const close = view();
    show();
    const reported = invalidateReportedRuntimeCatalog(queryClient, workingDirectoryRefFixture);
    expect(reads).toHaveLength(1);
    reads[0]?.resolve(complete);
    await reported;
    expect(state()?.data).toEqual(complete);
    void invalidateReportedRuntimeCatalog(queryClient, workingDirectoryRefFixture);
    expect(reads).toHaveLength(2);
    close();
  });

  test("after a failed read, the error shows and the next view reads again", async () => {
    const { reads, view, show, state } = setup();
    const close = view();
    show();
    reads[0]?.reject(new Error("The read failed."));
    await settle();
    expect(state()).toMatchObject({ status: "error", fetchStatus: "idle" });
    const { skills, models } = state()?.data ?? {};
    const error = state()?.error ?? null;
    expect(resolveRuntimeCatalogSurface(skills, error)).toEqual({
      catalog: null,
      error: "The read failed.",
    });
    expect(resolveRuntimeModelCatalogSurface(models, error).catalog).toEqual(modelCatalogFixture);
    close();
    const closeNext = view();
    expect(reads).toHaveLength(2);
    reads[1]?.resolve(complete);
    await settle();
    expect(state()?.data).toEqual(complete);
    closeNext();
  });

  test("after a reconnect, the client reads the complete catalog", async () => {
    const { queryClient, reads, view, show, state } = setup();
    const close = view();
    show();
    void queryClient.invalidateQueries();
    expect(reads).toHaveLength(2);
    reads[0]?.reject(new Error("The connection closed."));
    reads[1]?.resolve(complete);
    await settle();
    expect(state()?.data).toEqual(complete);
    close();
  });
});

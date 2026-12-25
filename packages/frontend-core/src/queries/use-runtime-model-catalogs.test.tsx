import "../test-support/dom-environment";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeKind,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren, ReactElement } from "react";
import { createClientQueryClient } from "../connection/client-query-client";
import { HostRuntimeStatusContext } from "../sessions/session-contexts";
import { IsolatedQueryWrapper } from "../test-support/isolated-query-wrapper";
import { createHookHarness } from "../test-support/react-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "../test-support/shared-test-fixtures";
import {
  type RuntimeCatalogRef,
  runtimeCatalogQueryKeys,
  runtimeCatalogQueryOptions,
} from "./runtime-catalog";
import { refetchFailedRuntimeQueries } from "./runtime-query-invalidation";
import {
  useRuntimeModelCatalogQuery,
  useRuntimeModelCatalogs,
  deriveActiveRuntimeProfileTargets,
} from "./use-runtime-model-catalogs";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../test-support/runner-fixture";

const CHECKOUT = testWorkspaceCheckout("/repo");

const descriptorByRuntime = {
  opencode: OPENCODE_RUNTIME_DESCRIPTOR,
  codex: CODEX_RUNTIME_DESCRIPTOR,
  claude: CLAUDE_RUNTIME_DESCRIPTOR,
  antigravity: ANTIGRAVITY_RUNTIME_DESCRIPTOR,
};

const catalogFor = (runtimeKind: RuntimeKind): AgentModelCatalog => ({
  runtime: descriptorByRuntime[runtimeKind],
  models: [],
  profiles: [],
  defaultModelsByProvider: {},
});

const runtimeCatalogFor = (runtimeKind: RuntimeKind): AgentRuntimeCatalog =>
  createRuntimeCatalogFixture({ models: catalogFor(runtimeKind) });

const readyRuntimeStatus = createHostRuntimeStatusContextValue();

const runtimeStatusRef = { current: readyRuntimeStatus };

const wrapper = ({ children }: PropsWithChildren): ReactElement => (
  <IsolatedQueryWrapper>
    <HostRuntimeStatusContext value={runtimeStatusRef.current}>{children}</HostRuntimeStatusContext>
  </IsolatedQueryWrapper>
);

afterEach(() => {
  runtimeStatusRef.current = readyRuntimeStatus;
});

describe("useRuntimeModelCatalogs", () => {
  test("skips each runtime separately without duplicate query warnings when no repository is selected", async () => {
    const client = createClientQueryClient();
    const runtimeKinds = ["opencode", "codex", "claude"] as const;
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeRef.runtimeKind),
    );
    const skippedWrapper = ({ children }: PropsWithChildren): ReactElement => (
      <QueryClientProvider client={client}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>{children}</HostRuntimeStatusContext>
      </QueryClientProvider>
    );
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: null,
        runtimeKinds,
        enabledRuntimeKinds: runtimeKinds,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper: skippedWrapper },
    );
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      await harness.mount();

      expect(
        warn.mock.calls.some(([message]) => String(message).includes("Duplicate Queries found")),
      ).toBe(false);
      expect(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.queryKey),
      ).toEqual([
        ["runtime-catalog", "skipped", "opencode"],
        ["runtime-catalog", "skipped", "codex"],
        ["runtime-catalog", "skipped", "claude"],
      ]);
      expect(loadCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest().resources).toEqual(
        runtimeKinds.map((runtimeKind) =>
          expect.objectContaining({
            runtimeKind,
            catalog: null,
            error: null,
            isEnabled: false,
            isLoading: false,
          }),
        ),
      );
    } finally {
      await harness.unmount();
      warn.mockRestore();
      client.clear();
    }
  });

  test("keeps cached catalog data without a loading state during a background refetch", async () => {
    const refetch = Promise.withResolvers<AgentRuntimeCatalog>();
    let loadAttempt = 0;
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      loadAttempt += 1;
      if (loadAttempt === 2) {
        return refetch.promise;
      }
      return runtimeCatalogFor(runtimeRef.runtimeKind);
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: ["opencode"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();
    await harness.waitFor((state) => state.resources[0]?.catalog !== null, 2000);
    await harness.run((state) => {
      void state.resources[0]?.retry();
    });
    await harness.waitFor(() => loadAttempt === 2, 2000);

    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({
        catalog: catalogFor("opencode"),
        isLoading: false,
        error: null,
      }),
    );

    refetch.resolve(runtimeCatalogFor("opencode"));
    await harness.unmount();
  });

  test("waits for a starting runtime before it reads the catalog", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeRef.runtimeKind),
    );
    const props = {
      checkout: CHECKOUT,
      runtimeKinds: ["opencode"] as const,
      enabledRuntimeKinds: ["opencode"] as const,
      loadRuntimeCatalog: loadCatalog,
    };
    runtimeStatusRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
      },
    });
    const harness = createHookHarness(useRuntimeModelCatalogs, props, { wrapper });

    await harness.mount();
    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({ catalog: null, isLoading: true, error: null }),
    );
    expect(loadCatalog).not.toHaveBeenCalled();

    runtimeStatusRef.current = readyRuntimeStatus;
    await harness.update(props);
    await harness.waitFor((state) => state.resources[0]?.catalog !== null, 2000);

    expect(harness.getLatest().resources[0]?.isLoading).toBe(false);
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test("keeps each runtime loading and error state independent", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      if (runtimeRef.runtimeKind === "codex") {
        throw new Error("Codex catalog failed");
      }
      return runtimeCatalogFor(runtimeRef.runtimeKind);
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode", "codex"] as const,
        enabledRuntimeKinds: ["opencode", "codex"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();
    await harness.waitFor(
      (state) => state.resources.every((resource) => !resource.isLoading),
      2000,
    );

    expect(harness.getLatest().resources).toEqual([
      expect.objectContaining({
        runtimeKind: "opencode",
        catalog: catalogFor("opencode"),
        error: null,
      }),
      expect.objectContaining({
        runtimeKind: "codex",
        catalog: null,
        error: "Codex catalog failed",
      }),
    ]);
    expect(loadCatalog).toHaveBeenCalledTimes(2);
    await harness.unmount();
  });

  test("loads only enabled runtimes and supports a user retry", async () => {
    let codexAttempts = 0;
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      if (runtimeRef.runtimeKind === "codex") {
        codexAttempts += 1;
        if (codexAttempts === 1) {
          throw new Error("Codex catalog failed");
        }
      }
      return runtimeCatalogFor(runtimeRef.runtimeKind);
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode", "codex"] as const,
        enabledRuntimeKinds: ["codex"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();
    await harness.waitFor((state) => state.resources[1]?.error !== null, 2000);
    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({ runtimeKind: "opencode", catalog: null, isLoading: false }),
    );

    await harness.run(async (state) => {
      await state.resources[1]?.retry();
    });
    await harness.waitFor((state) => state.resources[1]?.catalog !== null, 2000);

    expect(harness.getLatest().resources[1]).toEqual(
      expect.objectContaining({ runtimeKind: "codex", catalog: catalogFor("codex"), error: null }),
    );
    expect(loadCatalog).toHaveBeenCalledTimes(2);
    await harness.unmount();
  });

  test("keeps cached catalog data next to the error after a failed refetch", async () => {
    let readShouldFail = false;
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) => {
      if (readShouldFail) {
        throw new Error("OpenCode catalog refetch failed");
      }
      return runtimeCatalogFor(runtimeRef.runtimeKind);
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: ["opencode"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();
    await harness.waitFor((state) => state.resources[0]?.catalog !== null, 2000);
    readShouldFail = true;
    await harness.run(async (state) => {
      await state.resources[0]?.retry();
    });
    await harness.waitFor((state) => state.resources[0]?.error !== null, 2000);
    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({
        catalog: catalogFor("opencode"),
        isLoading: false,
        error: "OpenCode catalog refetch failed",
      }),
    );

    readShouldFail = false;
    await harness.run(async (state) => {
      await state.resources[0]?.retry();
    });
    await harness.waitFor((state) => state.resources[0]?.error === null, 2000);
    expect(harness.getLatest().resources[0]?.catalog).toEqual(catalogFor("opencode"));
    await harness.unmount();
  });

  test("explains a runtime that cannot serve its catalog without reading it", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeRef.runtimeKind),
    );
    runtimeStatusRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "disabled" }),
      },
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: ["opencode"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();

    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({
        catalog: null,
        isLoading: false,
        error: null,
        unavailableReason: expect.stringContaining("OpenCode"),
      }),
    );
    expect(loadCatalog).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("hides a read error and offers no retry while the runtime is not ready", async () => {
    const loadCatalog = mock(async (): Promise<AgentRuntimeCatalog> => {
      throw new Error("OpenCode catalog read failed");
    });
    const props = {
      checkout: CHECKOUT,
      runtimeKinds: ["opencode"] as const,
      enabledRuntimeKinds: ["opencode"] as const,
      loadRuntimeCatalog: loadCatalog,
    };
    const harness = createHookHarness(useRuntimeModelCatalogs, props, { wrapper });

    await harness.mount();
    await harness.waitFor(
      (state) => state.resources[0]?.error === "OpenCode catalog read failed",
      2000,
    );

    runtimeStatusRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "restarting" }),
      },
    });
    await harness.update(props);
    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({ catalog: null, isLoading: true, error: null }),
    );

    runtimeStatusRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "error" }),
      },
    });
    await harness.update(props);
    expect(harness.getLatest().resources[0]).toEqual(
      expect.objectContaining({
        isLoading: false,
        error: null,
        unavailableReason: expect.stringContaining("OpenCode"),
      }),
    );
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test("keeps cached models next to a failed model response until a read succeeds", async () => {
    const refreshedCatalog: AgentModelCatalog = {
      ...catalogFor("opencode"),
      defaultModelsByProvider: { openai: "gpt-5" },
    };
    const responses: AgentRuntimeCatalog[] = [
      runtimeCatalogFor("opencode"),
      { models: { status: "failed", message: "OpenCode model list failed" } },
      { models: { status: "failed", message: "OpenCode model list failed again" } },
      createRuntimeCatalogFixture({ models: refreshedCatalog }),
    ];
    const loadCatalog = mock(async () => {
      const response = responses.shift();
      if (!response) {
        throw new Error("unexpected catalog read");
      }
      return response;
    });
    const harness = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: ["opencode"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper },
    );

    await harness.mount();
    await harness.waitFor((state) => state.resources[0]?.catalog !== null, 2000);
    for (const message of ["OpenCode model list failed", "OpenCode model list failed again"]) {
      await harness.run(async (state) => {
        await state.resources[0]?.retry();
      });
      await harness.waitFor((state) => state.resources[0]?.error === message, 2000);
      expect(harness.getLatest().resources[0]).toEqual(
        expect.objectContaining({ catalog: catalogFor("opencode"), isLoading: false }),
      );
    }

    await harness.run(async (state) => {
      await state.resources[0]?.retry();
    });
    await harness.waitFor((state) => state.resources[0]?.error === null, 2000);
    expect(harness.getLatest().resources[0]?.catalog).toEqual(refreshedCatalog);
    await harness.unmount();
  });

  test("shows the workspace models in a new folder while its own catalog loads", async () => {
    const client = createClientQueryClient();
    const sharedWrapper = ({ children }: PropsWithChildren): ReactElement => (
      <QueryClientProvider client={client}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>{children}</HostRuntimeStatusContext>
      </QueryClientProvider>
    );
    const rootCatalog = { ...catalogFor("opencode"), defaultModelsByProvider: { root: "model" } };
    const worktreeCatalog = {
      ...catalogFor("opencode"),
      defaultModelsByProvider: { worktree: "model" },
    };
    const worktreeRead = Promise.withResolvers<AgentRuntimeCatalog>();
    const loadCatalog = mock((runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeRef.workingDirectory === "/repo"
        ? Promise.resolve(createRuntimeCatalogFixture({ models: rootCatalog }))
        : worktreeRead.promise,
    );
    const workspace = createHookHarness(
      useRuntimeModelCatalogs,
      {
        checkout: CHECKOUT,
        runtimeKinds: ["opencode"] as const,
        enabledRuntimeKinds: ["opencode"] as const,
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper: sharedWrapper },
    );
    await workspace.mount();
    await workspace.waitFor((state) => state.resources[0]?.catalog !== null, 2000);

    const session = createHookHarness(
      useRuntimeModelCatalogQuery,
      {
        runtimeRef: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/wt",
        },
        loadRuntimeCatalog: loadCatalog,
      },
      { wrapper: sharedWrapper },
    );
    await session.mount();
    expect(session.getLatest()).toEqual(
      expect.objectContaining({ catalog: rootCatalog, isLoading: false, error: null }),
    );

    worktreeRead.resolve(createRuntimeCatalogFixture({ models: worktreeCatalog }));
    await session.waitFor((state) => state.catalog === worktreeCatalog, 2000);
    await session.unmount();
    await workspace.unmount();
  });

  test("shows the models of the same profile from another workspace on the same runner", async () => {
    const client = createClientQueryClient();
    const sharedWrapper = ({ children }: PropsWithChildren): ReactElement => (
      <QueryClientProvider client={client}>
        <HostRuntimeStatusContext value={readyRuntimeStatus}>{children}</HostRuntimeStatusContext>
      </QueryClientProvider>
    );
    const pending = Promise.withResolvers<AgentRuntimeCatalog>();
    const models = catalogFor("opencode");
    const otherWorkspace = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    } as const;
    client.setQueryData(runtimeCatalogQueryKeys.catalog(otherWorkspace), {
      models: { status: "available", catalog: models },
    });
    const read = (runnerId: string) =>
      createHookHarness(
        useRuntimeModelCatalogQuery,
        {
          runtimeRef: { ...otherWorkspace, runnerId, workspaceId: "workspace-2" },
          loadRuntimeCatalog: () => pending.promise,
        },
        { wrapper: sharedWrapper },
      );

    const sameRunner = read(TEST_RUNNER_ID);
    await sameRunner.mount();
    expect(sameRunner.getLatest()).toMatchObject({ catalog: models, isLoading: false });

    const otherRunner = read("another-runner");
    await otherRunner.mount();
    expect(otherRunner.getLatest()).toMatchObject({ catalog: null, isLoading: true });
    await sameRunner.unmount();
    await otherRunner.unmount();
  });

  test("shows one runtime directory as loading while its runtime starts", async () => {
    const loadCatalog = mock(async (runtimeRef: RuntimeWorkingDirectoryRef) =>
      runtimeCatalogFor(runtimeRef.runtimeKind),
    );
    const props = {
      runtimeRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/wt",
      } as const,
      loadRuntimeCatalog: loadCatalog,
    };
    runtimeStatusRef.current = createHostRuntimeStatusContextValue({
      statusByKind: {
        opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
      },
    });
    const harness = createHookHarness(useRuntimeModelCatalogQuery, props, { wrapper });

    await harness.mount();
    expect(harness.getLatest()).toEqual(
      expect.objectContaining({ catalog: null, isLoading: true, error: null }),
    );
    expect(loadCatalog).not.toHaveBeenCalled();

    runtimeStatusRef.current = readyRuntimeStatus;
    await harness.update(props);
    await harness.waitFor((state) => state.catalog !== null, 2000);

    expect(harness.getLatest().isLoading).toBe(false);
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  describe("for a view that only describes one model", () => {
    const model = { providerId: "claude", modelId: "opus" };
    const entry = (modelName: string, modelId = "opus"): AgentModelCatalog["models"][number] => ({
      id: `claude/${modelId}`,
      providerId: "claude",
      providerName: "Claude",
      modelId,
      modelName,
      variants: ["high"],
    });
    const catalogWith = (overrides: Partial<AgentModelCatalog>): AgentModelCatalog => ({
      ...catalogFor("claude"),
      ...overrides,
    });
    const folder = (overrides: Partial<RuntimeCatalogRef> = {}): RuntimeCatalogRef => ({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "claude",
      workingDirectory: "/repo",
      ...overrides,
    });
    const described = async (
      cached: { ref: RuntimeCatalogRef; catalog: AgentModelCatalog; stale?: boolean }[],
      ownError?: Error,
    ) => {
      const client = createClientQueryClient();
      for (const { ref, catalog, stale } of cached) {
        const queryKey = runtimeCatalogQueryKeys.catalog(ref);
        client.setQueryData(queryKey, { models: { status: "available", catalog } });
        if (stale) await client.invalidateQueries({ queryKey, refetchType: "none" });
      }
      const ownCatalog = catalogWith({ models: [entry("Own name")] });
      const loadCatalog = mock(async (_ref: RuntimeWorkingDirectoryRef) => {
        if (ownError) throw ownError;
        return createRuntimeCatalogFixture({ models: ownCatalog });
      });
      if (ownError) {
        await client
          .fetchQuery(
            runtimeCatalogQueryOptions(folder({ workingDirectory: "/repo/wt" }), loadCatalog),
          )
          .catch(() => undefined);
        loadCatalog.mockClear();
      }
      const harness = createHookHarness(
        useRuntimeModelCatalogQuery,
        {
          runtimeRef: folder({ workingDirectory: "/repo/wt" }),
          loadRuntimeCatalog: loadCatalog,
          describedModel: model,
        },
        {
          wrapper: ({ children }: PropsWithChildren): ReactElement => (
            <QueryClientProvider client={client}>
              <HostRuntimeStatusContext value={readyRuntimeStatus}>
                {children}
              </HostRuntimeStatusContext>
            </QueryClientProvider>
          ),
        },
      );
      await harness.mount();
      return { client, harness, loadCatalog, ownCatalog };
    };

    test.each([
      { name: "lists the model", catalog: catalogWith({ models: [entry("Opus 5.6")] }) },
      {
        name: "lists the model as disabled",
        catalog: catalogWith({ disabledEntries: [entry("Opus 5.6")] }),
      },
      {
        name: "lists the model under its new ID",
        catalog: catalogWith({ models: [{ ...entry("Opus 5.6", "opus-5"), aliases: ["opus"] }] }),
      },
    ])("reads no catalog when a fresh one of the profile $name", async ({ catalog }) => {
      const { harness, loadCatalog } = await described([
        { ref: folder({ workspaceId: "workspace-2" }), catalog },
      ]);

      expect(harness.getLatest()).toMatchObject({ catalog, isLoading: false, error: null });
      expect(loadCatalog).not.toHaveBeenCalled();
      await harness.unmount();
    });

    test("shows a new name of the borrowed catalog while the view stays open", async () => {
      const { client, harness, loadCatalog } = await described([
        { ref: folder(), catalog: catalogWith({ models: [entry("Opus 5.6")] }) },
      ]);
      const renamed = catalogWith({ models: [entry("Opus 5.7")] });

      await harness.run(() => {
        client.setQueryData(runtimeCatalogQueryKeys.catalog(folder()), {
          models: { status: "available", catalog: renamed },
        });
      });

      await harness.waitFor((state) => state.catalog?.models[0]?.modelName === "Opus 5.7", 500);
      expect(loadCatalog).not.toHaveBeenCalled();
      await harness.unmount();
    });

    test.each([
      {
        name: "is invalidated",
        change: (client: QueryClient) =>
          client.invalidateQueries({
            queryKey: runtimeCatalogQueryKeys.catalog(folder()),
            refetchType: "none",
          }),
      },
      {
        name: "is removed",
        change: async (client: QueryClient) =>
          client.removeQueries({ queryKey: runtimeCatalogQueryKeys.catalog(folder()) }),
      },
    ])("reads its own folder when the borrowed catalog $name", async ({ change }) => {
      const { client, harness, loadCatalog, ownCatalog } = await described([
        { ref: folder(), catalog: catalogWith({ models: [entry("Opus 5.6")] }) },
      ]);
      expect(loadCatalog).not.toHaveBeenCalled();

      await harness.run(() => change(client));

      await harness.waitFor((state) => state.catalog === ownCatalog, 500);
      expect(loadCatalog).toHaveBeenCalledTimes(1);
      await harness.unmount();
    });

    test("keeps the read error of its own folder and reads it again on return", async () => {
      const { client, harness, loadCatalog } = await described(
        [{ ref: folder(), catalog: catalogWith({ models: [entry("Opus 5.6")] }) }],
        new Error("Sign in to Claude."),
      );

      await harness.waitFor((state) => state.error === "Sign in to Claude.", 500);
      const reads = loadCatalog.mock.calls.length;
      expect(reads).toBeLessThanOrEqual(1);

      await harness.run(() => refetchFailedRuntimeQueries(client));

      expect(loadCatalog).toHaveBeenCalledTimes(reads + 1);
      expect(harness.getLatest().error).toBe("Sign in to Claude.");
      await harness.unmount();
    });

    test("prefers the names of its own workspace", async () => {
      const inWorkspace = catalogWith({ models: [entry("Workspace name")] });
      const { harness, loadCatalog } = await described([
        {
          ref: folder({ workspaceId: "workspace-2" }),
          catalog: catalogWith({ models: [entry("Other name")] }),
        },
        { ref: folder(), catalog: inWorkspace },
      ]);

      expect(harness.getLatest().catalog).toBe(inWorkspace);
      expect(loadCatalog).not.toHaveBeenCalled();
      await harness.unmount();
    });

    test("keeps the fresh catalog of its own folder, also when it does not list the model", async () => {
      const own = catalogWith({ models: [entry("Haiku 5.5", "haiku")] });
      const { harness, loadCatalog } = await described([
        { ref: folder(), catalog: catalogWith({ models: [entry("Opus 5.6")] }) },
        { ref: folder({ workingDirectory: "/repo/wt" }), catalog: own },
      ]);

      expect(harness.getLatest().catalog).toBe(own);
      expect(loadCatalog).not.toHaveBeenCalled();
      await harness.unmount();
    });

    test.each([
      { name: "does not list the model", ref: folder(), known: entry("Haiku 5.5", "haiku") },
      { name: "is stale", ref: folder(), known: entry("Old name"), stale: true },
      {
        name: "belongs to another profile",
        ref: folder({ runtimeProfileId: "claude-work" }),
        known: entry("Work name"),
      },
      {
        name: "belongs to another runner",
        ref: folder({ runnerId: "another-runner" }),
        known: entry("Remote name"),
      },
    ])("reads its own folder when the known catalog $name", async ({ ref, known, stale }) => {
      const { harness, loadCatalog, ownCatalog } = await described([
        { ref, catalog: catalogWith({ models: [known] }), ...(stale && { stale }) },
      ]);

      await harness.waitFor((state) => state.catalog === ownCatalog, 2000);
      expect(loadCatalog).toHaveBeenCalledTimes(1);
      expect(loadCatalog.mock.calls[0]?.[0].workingDirectory).toBe("/repo/wt");
      await harness.unmount();
    });
  });
});

describe("deriveActiveRuntimeProfileTargets", () => {
  const targetsFor = (
    profiles: ReadonlyArray<{
      kind: RuntimeKind;
      id?: string;
      enabled: boolean;
      state: "ready" | "disabled" | "error";
    }>,
    allowedKinds: readonly RuntimeKind[],
  ) =>
    deriveActiveRuntimeProfileTargets(
      profiles.map(({ kind, id, enabled, state }) => ({
        id: id ?? kind,
        runtimeKind: kind,
        removed: false,
        status: createHostRuntimeStatusFixture({ kind, enabled, state }),
      })),
      allowedKinds,
    );

  test("keeps an enabled profile and drops one that the user disabled", () => {
    expect(
      targetsFor(
        [
          { kind: "opencode", enabled: true, state: "ready" },
          { kind: "codex", enabled: false, state: "disabled" },
        ],
        ["opencode", "codex"],
      ),
    ).toEqual([{ runtimeKind: "opencode", runtimeProfileId: "opencode" }]);
  });

  test("drops a profile whose stop failed after the user disabled it", () => {
    expect(targetsFor([{ kind: "codex", enabled: false, state: "error" }], ["codex"])).toEqual([]);
  });

  test("keeps an enabled profile while its lifecycle state is disabled", () => {
    expect(
      targetsFor(
        [{ kind: "codex", id: "codex-work", enabled: true, state: "disabled" }],
        ["codex"],
      ),
    ).toEqual([{ runtimeKind: "codex", runtimeProfileId: "codex-work" }]);
  });

  test("lists no targets when every matching profile is disabled", () => {
    expect(
      targetsFor(
        [
          { kind: "opencode", enabled: false, state: "disabled" },
          { kind: "codex", enabled: false, state: "error" },
        ],
        ["opencode", "codex"],
      ),
    ).toEqual([]);
  });

  test("falls back to default profiles when the host reports no profiles", () => {
    expect(deriveActiveRuntimeProfileTargets([], ["opencode", "codex"])).toEqual([
      { runtimeKind: "opencode", runtimeProfileId: "opencode" },
      { runtimeKind: "codex", runtimeProfileId: "codex" },
    ]);
  });

  test("keeps a status-less profile only for an allowed kind", () => {
    expect(
      deriveActiveRuntimeProfileTargets(
        [
          { id: "opencode", runtimeKind: "opencode", status: null },
          { id: "antigravity", runtimeKind: "antigravity", status: null },
        ],
        ["opencode", "codex"],
      ),
    ).toEqual([{ runtimeKind: "opencode", runtimeProfileId: "opencode" }]);
  });
});

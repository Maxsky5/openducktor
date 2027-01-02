import {
  seedTestRunner,
  testTwoRunnerWorkspace,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { expect, mock, test } from "bun:test";
import {
  type AgentRuntimePreviewModelsInput,
  CLAUDE_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  RUNNER_MODEL_CHOICES_CAPABILITY,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { modelSettingsQueryOptions } from "@openducktor/frontend-core/queries/model-settings";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
} from "@/test-utils/shared-test-fixtures";
import { useRuntimeCatalogBootstrap } from "@openducktor/frontend-core/queries/use-runtime-catalog-bootstrap";
import {
  RUNTIME_CATALOG_STALE_TIME_MS,
  runtimeCatalogQueryKeys,
} from "@openducktor/frontend-core/queries/runtime-catalog";

const MODEL_CATALOG: AgentModelCatalog = {
  models: [],
  defaultModelsByProvider: {},
};

const runtimeCatalog = createRuntimeCatalogFixture({ models: MODEL_CATALOG });

const repoCatalogKey = (repoPath: string) =>
  runtimeCatalogQueryKeys.catalog({
    runnerId: TEST_RUNNER_ID,
    workspaceId: repoPath === "/repo" ? "workspace" : "other",
    runtimeKind: "opencode",
    workingDirectory: repoPath,
  });

type BootstrapArgs = Parameters<typeof useRuntimeCatalogBootstrap>[0];

const runtimeStatus = (
  overrides: Partial<ReturnType<BootstrapArgs["statusForRunner"]>> = {},
): ReturnType<BootstrapArgs["statusForRunner"]> => ({
  isCurrent: true,
  readError: null,
  streamError: null,
  statusByKind: { opencode: createHostRuntimeStatusFixture({ kind: "opencode" }) },
  ...overrides,
});

/** The bootstrap input of one open workspace with a ready OpenCode runtime. */
const createArgs = (
  overrides: Partial<BootstrapArgs> & Pick<BootstrapArgs, "loadRepoRuntimeCatalog">,
): BootstrapArgs => ({
  workspaces: [],
  activeWorkspace: {
    workspaceId: "workspace",
    workspaceName: "Repo",
    checkouts: testWorkspaceRecordCheckouts("/repo"),
  },
  runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
  statusForRunner: () => runtimeStatus(),
  ...overrides,
});

const createHarness = (
  client: QueryClient,
  args: BootstrapArgs,
  hostClient: Partial<HostClient> = {},
) => {
  const connection = createTestClientConnection({ queryClient: client, client: hostClient });
  seedTestRunner(client);
  return createHookHarness((input: BootstrapArgs) => useRuntimeCatalogBootstrap(input), args, {
    wrapper: ({ children }) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
};
test("prefetches one catalog for each enabled and ready runtime", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const harness = createHarness(
    client,
    createArgs({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
      statusForRunner: () =>
        runtimeStatus({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
            claude: createHostRuntimeStatusFixture({ kind: "claude", state: "starting" }),
          },
        }),
      loadRepoRuntimeCatalog,
    }),
  );

  try {
    await harness.mount();
    await waitFor(() => expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1));

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    });
    expect(client.getQueryData<AgentRuntimeCatalog>(repoCatalogKey("/repo"))).toEqual(
      runtimeCatalog,
    );
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("a load reads only the catalogs of the saved active workspace", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(async (_ref: RuntimeWorkingDirectoryRef) => runtimeCatalog);
  const workspaces = ["other", "workspace"].map((workspaceId) => ({
    workspaceId,
    workspaceName: workspaceId,
    checkouts: testWorkspaceRecordCheckouts(`/${workspaceId}`),
    isActive: workspaceId === "workspace",
  }));
  const args = {
    workspaces,
    activeWorkspace: null,
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    statusForRunner: () => ({
      isCurrent: true,
      readError: null,
      streamError: null,
      statusByKind: { opencode: createHostRuntimeStatusFixture() },
    }),
    loadRepoRuntimeCatalog,
  };
  const harness = createHarness(client, args);
  try {
    await harness.mount();
    // The app selects the saved workspace after the first render.
    await harness.update({ ...args, activeWorkspace: workspaces[1]! });
    expect(loadRepoRuntimeCatalog.mock.calls.map(([ref]) => ref.workspaceId)).toEqual([
      "workspace",
    ]);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("warms one checkout per runner, including favorites outside the active workspace", async () => {
  const client = new QueryClient();
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const loadRepoRuntimeCatalog = mock(async (_ref: RuntimeWorkingDirectoryRef) => runtimeCatalog);
  const local = {
    isCurrent: true,
    readError: null,
    streamError: null,
    statusByKind: { opencode: createHostRuntimeStatusFixture() },
  };
  const work = {
    id: "work",
    runtimeKind: "claude" as const,
    name: "Work",
    removed: false,
    revision: 1,
    status: createHostRuntimeStatusFixture({ kind: "claude" }),
  };
  const harness = createHarness(client, {
    workspaces: [
      {
        workspaceId: "other",
        workspaceName: "Other",
        checkouts: [...testWorkspaceRecordCheckouts("/different"), ...checkouts.slice(1)],
      },
      { workspaceId: "workspace", workspaceName: "Repo", checkouts: checkouts.slice(0, 1) },
    ],
    activeWorkspace: {
      workspaceId: "workspace",
      workspaceName: "Repo",
      checkouts: checkouts.slice(0, 1),
    },
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR],
    statusForRunner: (id) =>
      id === remote.runnerId
        ? {
            ...local,
            statusByKind: {},
            profilesById: {
              work,
              disabled: {
                ...work,
                id: "disabled",
                status: { ...work.status, enabled: false, state: "disabled" },
              },
            },
          }
        : local,
    loadRepoRuntimeCatalog,
  });
  client.setQueryData(runnerQueryKeys.list, list);
  try {
    await harness.mount();
    await waitFor(() => expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(2));
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
      runnerId: remote.runnerId,
      workspaceId: "other",
      workingDirectory: "/studio/repo",
      runtimeKind: "claude",
      runtimeProfileId: "work",
    });
    expect(client.getQueryData(repoCatalogKey("/repo"))).toEqual(runtimeCatalog);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("previews the models of a runner without a repository, and reads the model settings", async () => {
  const client = new QueryClient();
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  for (const runner of list.runners) runner.capabilities = [RUNNER_MODEL_CHOICES_CAPABILITY];
  const agentRuntimePreviewModels = mock(
    async (_input: AgentRuntimePreviewModelsInput) => runtimeCatalog,
  );
  const settings = { levels: [] };
  const args = createArgs({
    activeWorkspace: {
      workspaceId: "workspace",
      workspaceName: "Repo",
      checkouts: checkouts.slice(0, 1),
    },
    statusForRunner: () =>
      runtimeStatus({
        profilesById: {
          opencode: {
            id: "opencode",
            runtimeKind: "opencode",
            name: "OpenCode",
            removed: false,
            revision: 1,
            status: createHostRuntimeStatusFixture({ kind: "opencode" }),
          },
        },
      }),
    loadRepoRuntimeCatalog: async () => runtimeCatalog,
  });
  const harness = createHarness(client, args, {
    agentRuntimePreviewModels,
    modelSettingsRead: async () => settings,
  });
  client.setQueryData(runnerQueryKeys.list, list);
  try {
    await harness.mount();
    await waitFor(() =>
      expect(client.getQueryData(modelSettingsQueryOptions().queryKey)).toEqual(settings),
    );
    expect(agentRuntimePreviewModels.mock.calls).toEqual([
      [{ runnerId: remote.runnerId, runtimeKind: "opencode" }],
    ]);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("refreshes expired models without an open picker and keeps the previous catalog", async () => {
  const client = new QueryClient();
  const key = repoCatalogKey("/repo");
  client.setQueryData(key, runtimeCatalog);
  const refresh = Promise.withResolvers<AgentRuntimeCatalog>();
  const loadRepoRuntimeCatalog = mock(() => refresh.promise);
  const harness = createHarness(client, {
    workspaces: [],
    activeWorkspace: {
      workspaceId: "workspace",
      workspaceName: "Repo",
      checkouts: testWorkspaceRecordCheckouts(),
    },
    runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
    statusForRunner: () => ({
      isCurrent: true,
      readError: null,
      streamError: null,
      statusByKind: { opencode: createHostRuntimeStatusFixture() },
    }),
    loadRepoRuntimeCatalog,
  });
  try {
    await harness.mount();
    expect(loadRepoRuntimeCatalog).not.toHaveBeenCalled();
    await harness.run(() => {
      client.setQueryData(key, runtimeCatalog, {
        updatedAt: Date.now() - RUNTIME_CATALOG_STALE_TIME_MS,
      });
    });
    await waitFor(() => expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(key)).toEqual(runtimeCatalog);
    await harness.run(() => refresh.reject(new Error("Catalog offline")));
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe("error"));
    expect(client.getQueryData(key)).toEqual(runtimeCatalog);
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("reuses a fresh catalog without another host read", async () => {
  const client = new QueryClient();
  client.setQueryData(repoCatalogKey("/repo"), runtimeCatalog);
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const harness = createHarness(client, createArgs({ loadRepoRuntimeCatalog }));

  try {
    await harness.mount();
    await waitFor(() => expect(client.getQueryState(repoCatalogKey("/repo"))).toBeDefined());

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("reloads an invalidated catalog when the runtime is ready", async () => {
  const client = new QueryClient();
  client.setQueryData(repoCatalogKey("/repo"), runtimeCatalog);
  await client.invalidateQueries({ queryKey: repoCatalogKey("/repo") });
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const harness = createHarness(client, createArgs({ loadRepoRuntimeCatalog }));

  try {
    await harness.mount();
    await waitFor(() => expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1));

    expect(client.getQueryState(repoCatalogKey("/repo"))?.isInvalidated).toBe(false);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("loads a catalog when a runtime becomes ready after startup", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const args = createArgs({
    statusForRunner: () =>
      runtimeStatus({
        statusByKind: {
          opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: "starting" }),
        },
      }),
    loadRepoRuntimeCatalog,
  });
  const harness = createHarness(client, args);

  try {
    await harness.mount();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);

    await harness.update({
      ...args,
      statusForRunner: () => runtimeStatus(),
    });
    await waitFor(() => expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(1));
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("loads the new repository catalogs after a workspace switch", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const args = createArgs({ loadRepoRuntimeCatalog });
  const harness = createHarness(client, args);

  try {
    await harness.mount();
    await waitFor(() =>
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      }),
    );

    await harness.update({
      ...args,
      workspaces: [],
      activeWorkspace: {
        workspaceId: "other",
        workspaceName: "Other",
        checkouts: testWorkspaceRecordCheckouts("/other"),
      },
    });
    await waitFor(() =>
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "other",
        runtimeKind: "opencode",
        workingDirectory: "/other",
      }),
    );
    expect(client.getQueryData<AgentRuntimeCatalog>(repoCatalogKey("/other"))).toEqual(
      runtimeCatalog,
    );
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("does not read catalogs without an active workspace", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const harness = createHarness(
    client,
    createArgs({ activeWorkspace: null, loadRepoRuntimeCatalog }),
  );

  try {
    await harness.mount();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

test("does not read catalogs while host runtime status is not current", async () => {
  const client = new QueryClient();
  const loadRepoRuntimeCatalog = mock(
    async (_runtimeRef: RuntimeWorkingDirectoryRef) => runtimeCatalog,
  );
  const harness = createHarness(
    client,
    createArgs({
      statusForRunner: () => runtimeStatus({ isCurrent: false }),
      loadRepoRuntimeCatalog,
    }),
  );

  try {
    await harness.mount();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(loadRepoRuntimeCatalog).toHaveBeenCalledTimes(0);
  } finally {
    await harness.unmount();
    client.clear();
  }
});

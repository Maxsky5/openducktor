import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { describe, expect, mock, onTestFinished, test } from "bun:test";
import type { AgentModelFavorite, AgentModelFavoriteEdit } from "@openducktor/contracts";
import type { PropsWithChildren, ReactElement } from "react";
import type { HostClient } from "@openducktor/host-client";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { usageSourcesQueryOptions } from "../../queries/usage";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { createSettingsSnapshotFixture } from "../../test-support/shared-test-fixtures";
import { useAgentModelFavorites } from "./use-agent-model-favorites";

const createHost = (client: Partial<HostClient>) => {
  const connection = createTestClientConnection({ client });
  onTestFinished(() => connection.dispose());
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  return { wrapper, queryClient: connection.queryClient };
};

const favorite: AgentModelFavorite = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  providerId: "openai",
  modelId: "gpt-5",
};

const concurrentFavorite: AgentModelFavorite = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  providerId: "openai",
  modelId: "gpt-5.6-sol",
};

const useTwoAgentModelFavorites = (args: {
  runnerId: string;
  saveAgentModelFavorites: (change: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
}) => ({
  first: useAgentModelFavorites(args),
  second: useAgentModelFavorites(args),
});

describe("useAgentModelFavorites", () => {
  test("removes the saved alias by its exact runner key", async () => {
    const savedAliases = [{ ...favorite, modelId: "gpt-latest" }];
    const workspaceGetSettingsSnapshot = mock(async () =>
      createSettingsSnapshotFixture({ agentModelFavorites: [...savedAliases, concurrentFavorite] }),
    );
    const saveAgentModelFavorites = mock(async (_change: AgentModelFavoriteEdit) => [
      concurrentFavorite,
    ]);
    const harness = createHookHarness(
      useAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites },
      createHost({ workspaceGetSettingsSnapshot }),
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.favorites !== null, 2000);
      await harness.run((state) => state.toggleFavorite(favorite, savedAliases));
      await harness.waitFor((state) => state.favorites?.length === 1, 2000);

      expect(saveAgentModelFavorites).toHaveBeenCalledTimes(1);
      expect(saveAgentModelFavorites).toHaveBeenCalledWith({
        target: savedAliases[0],
        favorite: false,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("saving a favorite updates runner settings and leaves cached Usage filters intact", async () => {
    const { wrapper, queryClient } = createHost({
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      usageSourcesList: async () => [
        { id: "work", runtimeKind: "codex", runtimeProfileNames: ["Work"] },
      ],
    });
    const harness = createHookHarness(
      useAgentModelFavorites,
      {
        runnerId: TEST_RUNNER_ID,
        saveAgentModelFavorites: async (change: AgentModelFavoriteEdit) => [change.target],
      },
      { wrapper },
    );
    try {
      const settings = settingsSnapshotQueryOptions(TEST_RUNNER_ID);
      const filters = usageSourcesQueryOptions(TEST_RUNNER_ID);
      await queryClient.fetchQuery(settings);
      await queryClient.fetchQuery(filters);
      await harness.mount();
      await harness.waitFor((state) => state.canMutate);
      await harness.run((state) => state.toggleFavorite(favorite));
      await harness.waitFor((state) => state.isFavorite(favorite) && !state.isMutationPending);
      expect((await queryClient.fetchQuery(settings)).agentModelFavorites).toEqual([favorite]);
      expect((await queryClient.fetchQuery(filters)).map((source) => source.id)).toEqual(["work"]);
    } finally {
      await harness.unmount();
    }
  });

  test("composes writes from separate mounted hooks against the latest saved favorites", async () => {
    const firstWrite = Promise.withResolvers<AgentModelFavorite[]>();
    const saveAgentModelFavorites = mock(async (change: AgentModelFavoriteEdit) => {
      if (!change.favorite)
        return [favorite, concurrentFavorite].filter(
          (item) => item.modelId !== change.target.modelId,
        );
      if (change.target.modelId === favorite.modelId) return firstWrite.promise;
      return [favorite, change.target];
    });
    const harness = createHookHarness(
      useTwoAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites },
      createHost({ workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture() }),
    );
    try {
      await harness.mount();
      await harness.waitFor(({ first, second }) => first.canMutate && second.canMutate);
      await harness.run(({ first }) => first.toggleFavorite(favorite));
      await harness.waitFor(({ first }) => first.isMutationPending);
      await harness.run(({ second }) => second.toggleFavorite(concurrentFavorite));
      expect(saveAgentModelFavorites).toHaveBeenCalledTimes(1);

      firstWrite.resolve([favorite]);
      await harness.waitFor(
        ({ first, second }) =>
          !second.isMutationPending &&
          first.isFavorite(concurrentFavorite) &&
          second.isFavorite(favorite),
      );
      expect(harness.getLatest().first.favorites).toEqual([favorite, concurrentFavorite]);

      await harness.run(({ first }) => first.toggleFavorite(favorite));
      await harness.waitFor(
        ({ second }) => !second.isMutationPending && !second.isFavorite(favorite),
      );
      expect(harness.getLatest().second.favorites).toEqual([concurrentFavorite]);
    } finally {
      await harness.unmount();
    }
  });

  test("shows rapid edits immediately and rolls back only the failed star", async () => {
    const first = Promise.withResolvers<AgentModelFavorite[]>();
    const saveAgentModelFavorites = mock(async () => [concurrentFavorite]).mockImplementationOnce(
      () => first.promise,
    );
    const harness = createHookHarness(
      useAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites },
      createHost({ workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture() }),
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.canMutate);
      await harness.run((state) => state.toggleFavorite(favorite));
      await harness.waitFor((state) => state.isMutationPending);
      expect(harness.getLatest().isFavorite(favorite)).toBe(true);
      await harness.run((state) => state.toggleFavorite(concurrentFavorite));
      await harness.waitFor((state) => state.isFavorite(concurrentFavorite));
      expect(saveAgentModelFavorites).toHaveBeenCalledTimes(1);

      first.reject(new Error("Model unavailable"));
      await harness.waitFor((state) => !state.isMutationPending);
      expect(harness.getLatest().favorites).toEqual([concurrentFavorite]);
      expect(harness.getLatest().mutationError).toBe("Model unavailable");
    } finally {
      await harness.unmount();
    }
  });

  test("does not turn a settings read failure into an empty favorites list", async () => {
    const workspaceGetSettingsSnapshot = mock(async () => {
      throw new Error("Settings unavailable");
    });
    const harness = createHookHarness(
      useAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites: mock(async () => []) },
      createHost({ workspaceGetSettingsSnapshot }),
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.readError !== null, 2000);
      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          favorites: null,
          readError: "Settings unavailable",
          canMutate: false,
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("blocks favorite writes while a cached settings refetch has failed", async () => {
    const initialSnapshot = createSettingsSnapshotFixture({ agentModelFavorites: [favorite] });
    let readShouldFail = false;
    const workspaceGetSettingsSnapshot = mock(async () => {
      if (readShouldFail) {
        throw new Error("Settings refetch failed");
      }
      return initialSnapshot;
    });
    const saveAgentModelFavorites = mock(async () => []);
    const harness = createHookHarness(
      useAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites },
      createHost({ workspaceGetSettingsSnapshot }),
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.favorites !== null, 2000);
      readShouldFail = true;
      await harness.run((state) => state.retryRead());
      await harness.waitFor((state) => state.readError !== null, 2000);

      expect(harness.getLatest()).toEqual(
        expect.objectContaining({
          favorites: [favorite],
          readError: "Settings refetch failed",
          canMutate: false,
        }),
      );
      await harness.run((state) => state.toggleFavorite(favorite));
      expect(saveAgentModelFavorites).not.toHaveBeenCalled();

      readShouldFail = false;
      await harness.run((state) => state.retryRead());
      await harness.waitFor((state) => state.readError === null, 2000);
      await harness.run((state) => state.toggleFavorite(favorite));
      await harness.waitFor((state) => state.favorites?.length === 0);
    } finally {
      await harness.unmount();
    }
  });

  test("a failed edit keeps saved favorites and waits for valid settings before retrying", async () => {
    let saved = [concurrentFavorite];
    let readError = false;
    const saveAgentModelFavorites = mock(async ({ target }: AgentModelFavoriteEdit) => [
      ...saved,
      target,
    ]).mockRejectedValueOnce(new Error("Favorite write failed"));
    const harness = createHookHarness(
      useAgentModelFavorites,
      { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites },
      createHost({
        workspaceGetSettingsSnapshot: async () => {
          if (readError) throw new Error("Settings refetch failed");
          return createSettingsSnapshotFixture({ agentModelFavorites: saved });
        },
      }),
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.canMutate);
      await harness.run((state) => state.toggleFavorite(favorite));
      await harness.waitFor((state) => state.mutationError !== null);
      expect(harness.getLatest().mutationError).toBe("Favorite write failed");
      expect(harness.getLatest().favorites).toEqual([concurrentFavorite]);

      readError = true;
      await harness.run((state) => state.retryRead());
      await harness.waitFor((state) => state.readError !== null);
      await harness.run((state) => state.retryMutation());
      expect(saveAgentModelFavorites).toHaveBeenCalledTimes(1);

      readError = false;
      saved = [{ ...concurrentFavorite, modelId: "another" }];
      await harness.run((state) => state.retryRead());
      await harness.waitFor((state) => state.canMutate);
      expect(harness.getLatest().favorites).toEqual(saved);
      await harness.run((state) => state.retryMutation());
      await harness.waitFor((state) => state.isFavorite(favorite));
      expect(harness.getLatest().favorites).toEqual([...saved, favorite]);
      expect(saveAgentModelFavorites).toHaveBeenLastCalledWith({
        target: favorite,
        favorite: true,
      });
    } finally {
      await harness.unmount();
    }
  });
});

test("a late edit cannot move a star between two runners with the same model", async () => {
  const remote = { ...favorite, runnerId: crypto.randomUUID() };
  const snapshot = createSettingsSnapshotFixture({ agentModelFavorites: [remote] });
  const saved = Promise.withResolvers<AgentModelFavorite[]>();
  const saveAgentModelFavorites = mock((_change: AgentModelFavoriteEdit) => saved.promise);
  const props = { runnerId: TEST_RUNNER_ID, saveAgentModelFavorites };
  const harness = createHookHarness(
    useAgentModelFavorites,
    props,
    createHost({ workspaceGetSettingsSnapshot: async () => snapshot }),
  );
  try {
    await harness.mount();
    await harness.waitFor((state) => state.favorites !== null, 2000);
    expect(harness.getLatest().favorites).toEqual([]);
    await harness.run((state) => state.toggleFavorite(favorite));
    await harness.waitFor((state) => state.isMutationPending, 2000);
    await harness.update({ ...props, runnerId: remote.runnerId });
    expect(harness.getLatest().favorites).toEqual([remote]);
    saved.resolve([favorite, remote]);
    await harness.update(props);
    await harness.waitFor((state) => !state.isMutationPending, 2000);
    expect(harness.getLatest().favorites).toEqual([favorite]);
    expect(saveAgentModelFavorites).toHaveBeenCalledWith({ target: favorite, favorite: true });
  } finally {
    await harness.unmount();
  }
});

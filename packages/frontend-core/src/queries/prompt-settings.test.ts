import { specPlanBuildPromptKey } from "@openducktor/workflows/test-support";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { EffectiveRepoConfig, SettingsSnapshot } from "@openducktor/contracts";
import type { ClientConnection } from "../connection/client-connection";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { createSettingsSnapshotFixture } from "../test-support/shared-test-fixtures";
import { loadPromptSettings } from "./prompt-settings";
import { effectiveRepoConfigFixture } from "../test-support/repo-config-fixture";

const createRepoConfig = () =>
  effectiveRepoConfigFixture({
    promptOverrides: {
      [specPlanBuildPromptKey("messages.plan_start")]: {
        template: "repo planner {{task.id}}",
        baseVersion: 1,
        enabled: true,
      },
    },
    promptAppends: {
      [specPlanBuildPromptKey("messages.plan_start")]: { text: "repo append", enabled: true },
    },
  });

const createSettingsSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    globalPromptOverrides: {
      [specPlanBuildPromptKey("messages.spec_start")]: {
        template: "global kickoff {{task.id}}",
        baseVersion: 1,
        enabled: true,
      },
    },
  });

const workspaceGetRepoConfigMock = mock(
  async (_workspaceId: string): Promise<EffectiveRepoConfig> => createRepoConfig(),
);

const workspaceGetSettingsSnapshotMock = mock(async (): Promise<SettingsSnapshot> =>
  createSettingsSnapshot(),
);

let connection: ClientConnection;

beforeEach(() => {
  workspaceGetRepoConfigMock.mockClear();
  workspaceGetSettingsSnapshotMock.mockClear();
  connection = createTestClientConnection({
    client: {
      workspaceGetRepoConfig: workspaceGetRepoConfigMock,
      workspaceGetSettingsSnapshot: workspaceGetSettingsSnapshotMock,
    },
  });
});

afterEach(async () => {
  await connection.dispose();
});

describe("loadPromptSettings", () => {
  test("deduplicates concurrent loads for the same workspace", async () => {
    const repoDeferred = Promise.withResolvers<EffectiveRepoConfig>();
    const settingsDeferred = Promise.withResolvers<SettingsSnapshot>();

    workspaceGetRepoConfigMock.mockImplementationOnce(async () => repoDeferred.promise);
    workspaceGetSettingsSnapshotMock.mockImplementationOnce(async () => settingsDeferred.promise);

    const firstLoad = loadPromptSettings("repo", connection.queryClient);
    const secondLoad = loadPromptSettings("repo", connection.queryClient);

    repoDeferred.resolve(createRepoConfig());
    settingsDeferred.resolve(createSettingsSnapshot());

    const [firstResult, secondResult] = await Promise.all([firstLoad, secondLoad]);

    expect(workspaceGetRepoConfigMock).toHaveBeenCalledTimes(1);
    expect(workspaceGetSettingsSnapshotMock).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult).toEqual({
      global: {
        overrides: createSettingsSnapshot().globalPromptOverrides,
        appends: {},
      },
      repository: {
        overrides: createRepoConfig().promptOverrides,
        appends: createRepoConfig().promptAppends,
      },
    });
  });
});

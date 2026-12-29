import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { blockSharedSettings } from "../../test-support/repo-settings-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { describe, expect, mock, test } from "bun:test";
import {
  agentModelCatalogSchema,
  RUNTIME_DESCRIPTORS_BY_KIND,
  SHARED_SETTING_NAMES,
  SUBAGENT_QUESTION_GUIDANCE,
  type AgentMessageTarget,
  type AgentSessionModelSelection,
} from "@openducktor/contracts";
import type { LoadAgentRuntimeCatalogInput } from "@openducktor/core";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import { createSessionTurnPreparation } from "./session-turn-preparation";
import { localRepoSettingsRead } from "../workspaces/shared-repo-settings-reads";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createWorkspaceSettingsServiceTestDouble } from "../../test-support/service-test-doubles";
import { toSettingsSnapshot } from "../workspaces/workspace-settings-model";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

const target: AgentMessageTarget = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode",
  workingDirectory: "/repo/tree",
  externalSessionId: "saved",
  sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
};
const selected: AgentSessionModelSelection = {
  runtimeKind: "opencode",
  providerId: "provider",
  modelId: "current",
  profileId: "build",
  variant: "high",
};
const catalog = agentModelCatalogSchema.parse({
  runtime: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
  models: [
    {
      id: "provider/current",
      providerId: "provider",
      providerName: "Provider",
      modelId: "current",
      modelName: "Current",
      variants: ["low", "high"],
    },
  ],
  defaultModelsByProvider: { provider: "current" },
  profiles: [{ name: "build", mode: "primary" }],
});
/** `brokenSharedFile` blocks every shared setting, as a broken trusted file does. */
const setup = (brokenSharedFile = false, supportsSubagents = true) => {
  let currentCatalog = catalog;
  const catalogReads: LoadAgentRuntimeCatalogInput[] = [];
  let description = "First task context";
  const settings = createDefaultGlobalConfig();
  const readGlobalConfig = mock(() => Effect.succeed(settings));
  const getSettingsSnapshot = mock(() => Effect.succeed(toSettingsSnapshot(settings)));
  const preparation = createSessionTurnPreparation({
    supportsSubagents: Effect.succeed(supportsSubagents),
    taskWorkflows: builtinTaskWorkflows,
    settingsConfig: { readGlobalConfig },
    settings: createWorkspaceSettingsServiceTestDouble({
      readRepoSettings: () =>
        Effect.sync(() => {
          const read = localRepoSettingsRead(repoConfigFixture({ workspaceName: "Workspace" }));
          if (!brokenSharedFile) return read;
          return blockSharedSettings(read, [...SHARED_SETTING_NAMES]);
        }),
      getSettingsSnapshot,
    }),
    queries: {
      loadRuntimeCatalog: (input) =>
        Effect.sync(() => {
          catalogReads.push(input);
          return { models: { status: "available", catalog: currentCatalog } };
        }),
    },
    taskReader: {
      getTask: () =>
        Effect.succeed(
          taskCardFixture({
            artifactSummary: emptyArtifactSummary(),
            pendingRunnerId: null,
            runnerId: null,
            id: "task-1",
            title: "Current task",
            description,
            status: "in_progress",
            priority: 2,
            issueType: "task",
            createdAt: "2026-10-13T12:00:00Z",
            updatedAt: "2026-10-13T12:00:00Z",
          }),
        ),
    },
  });
  return {
    preparation,
    catalogReads,
    settingsReads: { global: readGlobalConfig, snapshot: getSettingsSnapshot },
    setDescription: (next: string) => {
      description = next;
    },
    setCatalog: (next: typeof catalog) => {
      currentCatalog = next;
    },
  };
};

describe("session turn preparation", () => {
  test.each([true, false])(
    "lists only tools of the connected runner (subagents %s)",
    async (supported) => {
      const { preparation } = setup(false, supported);
      const prompt = await Effect.runPromise(preparation.context(target));
      expect(prompt).toContain("odt_read_task");
      expect(prompt?.includes("odt_start_subagent")).toBe(supported);
      expect(prompt?.includes("odt_list_subagent_models")).toBe(supported);
      expect(prompt?.includes(SUBAGENT_QUESTION_GUIDANCE)).toBe(supported);
    },
  );

  test("reads current task context for each new turn", async () => {
    const { preparation, setDescription, settingsReads } = setup();
    expect(await Effect.runPromise(preparation.context(target))).toContain("First task context");
    setDescription("Edited after the client snapshot");
    const prompt = await Effect.runPromise(preparation.context(target));
    expect(prompt).toContain("Edited after the client snapshot");
    expect(prompt).not.toContain("First task context");
    expect(settingsReads.global).toHaveBeenCalledTimes(2);
    expect(settingsReads.snapshot).not.toHaveBeenCalled();
  });

  test("preserves a valid saved variant and accepts a live change to a catalog variant", async () => {
    const { preparation } = setup();
    expect(await Effect.runPromise(preparation.model(target, selected))).toEqual(selected);
    expect(
      await Effect.runPromise(
        preparation.model(target, selected, {
          kind: "change",
          previous: { ...selected, variant: "low" },
        }),
      ),
    ).toEqual(selected);
  });

  test("a saved model that the catalog has needs no shared default", async () => {
    const { preparation } = setup(true);
    expect(await Effect.runPromise(preparation.model(target, selected))).toEqual(selected);
    const repair = await Effect.runPromise(
      Effect.result(preparation.model(target, { ...selected, modelId: "gone" })),
    );
    expect(repair).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining(".openducktor.json is not valid JSON.") },
    });
  });

  test.each([{ profiles: [] }, { profiles: [{ name: "replacement", mode: "primary" as const }] }])(
    "requires explicit replacement for an obsolete profile",
    async ({ profiles }) => {
      const { preparation, setCatalog } = setup();
      setCatalog({ ...catalog, profiles: [...profiles] });
      const result = await Effect.runPromise(Effect.result(preparation.model(target, selected)));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { message: expect.stringContaining("Agent") },
      });
    },
  );

  test("keeps the saved model for a continuation without making it selectable", async () => {
    const { preparation, setCatalog } = setup();
    setCatalog({
      ...catalog,
      models: [],
      disabledEntries: catalog.models,
      disabledProfileName: "Team",
      defaultModelsByProvider: {},
    });
    await expect(Effect.runPromise(preparation.model(target, selected))).rejects.toThrow("Team");
    await expect(
      Effect.runPromise(
        preparation.model(target, selected, {
          kind: "change",
          previous: { ...selected, modelId: "other" },
        }),
      ),
    ).rejects.toThrow("No models are enabled in profile “Team”");
    expect(
      await Effect.runPromise(preparation.model(target, selected, { kind: "continuation" })),
    ).toMatchObject(selected);
  });

  test("an empty required profile catalog blocks a selection without a saved profile", async () => {
    const { preparation, setCatalog } = setup();
    setCatalog({ ...catalog, profiles: [] });
    const { profileId: _profileId, ...withoutProfile } = selected;
    expect(
      await Effect.runPromise(Effect.result(preparation.model(target, withoutProfile))),
    ).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining("catalog is empty") },
    });
  });

  test("reads only the models to check a model, and keeps the subagent restrictions", async () => {
    const { preparation, catalogReads } = setup();
    const subagent = {
      subagentId: "review",
      binding: {
        rolePolicy: { tools: ["odt_read_task" as const], readOnly: false },
        native: [{ kind: "opencode" as const, policy: [] }],
        mcpTools: ["odt_read_task" as const],
      },
    };
    await Effect.runPromise(preparation.model(target, selected));
    await Effect.runPromise(
      preparation.model(target, selected, { kind: "change", previous: selected }),
    );
    await Effect.runPromise(
      preparation.model(
        { ...target, sessionScope: { ...target.sessionScope, subagent } },
        selected,
      ),
    );
    expect(
      catalogReads.map(({ modelsOnly, forSubagent }) => ({ modelsOnly, forSubagent })),
    ).toEqual([
      { modelsOnly: true, forSubagent: undefined },
      { modelsOnly: true, forSubagent: undefined },
      { modelsOnly: true, forSubagent: true },
    ]);
  });

  test("rejects an invalid explicit configuration without choosing a replacement", async () => {
    const { preparation } = setup();
    const result = await Effect.runPromise(
      Effect.result(preparation.model(target, { ...selected, modelId: "obsolete" })),
    );
    expect(result._tag).toBe("Failure");
  });

  const claudeTarget: AgentMessageTarget = { ...target, runtimeKind: "claude" };
  const claudeModel = {
    id: "claude-opus-5-5",
    providerId: "claude",
    providerName: "Claude",
    modelId: "claude-opus-5-5",
    modelName: "Opus 5.5",
    variants: ["low", "max"],
  };

  describe("saved alias selections", () => {
    const aliasCatalog = agentModelCatalogSchema.parse({
      runtime: RUNTIME_DESCRIPTORS_BY_KIND.claude,
      models: [
        { ...claudeModel, aliases: ["opus"] },
        { ...claudeModel, id: "claude-haiku-5-5", modelId: "claude-haiku-5-5" },
      ],
      defaultModelsByProvider: { claude: "claude-haiku-5-5" },
    });
    const savedAlias: AgentSessionModelSelection = {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "opus",
      variant: "max",
    };
    test("a saved alias cannot select a disabled model for new work", async () => {
      const { preparation, setCatalog } = setup();
      setCatalog({
        ...aliasCatalog,
        models: aliasCatalog.models.slice(1),
        disabledEntries: aliasCatalog.models.slice(0, 1),
        disabledProfileName: "Default",
      });
      await expect(Effect.runPromise(preparation.model(claudeTarget, savedAlias))).rejects.toThrow(
        "disabled",
      );
      expect(
        await Effect.runPromise(
          preparation.model(claudeTarget, savedAlias, { kind: "continuation" }),
        ),
      ).toEqual({ ...savedAlias, modelId: claudeModel.modelId });
    });
    test("accepts the model that an alias points to and keeps its variant", async () => {
      const { preparation, setCatalog } = setup();
      setCatalog(aliasCatalog);
      expect(await Effect.runPromise(preparation.model(claudeTarget, savedAlias))).toEqual({
        ...savedAlias,
        modelId: "claude-opus-5-5",
      });
    });
  });
});

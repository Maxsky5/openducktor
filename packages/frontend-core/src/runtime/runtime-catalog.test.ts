import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSkillCatalog,
  AgentSlashCommandCatalog,
  AgentSubagentCatalog,
} from "@openducktor/core";
import { createHostRuntimeCatalogOperations } from "./runtime-catalog-operations";

const catalogFixture: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["default"],
    },
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
  profiles: [{ id: "build", label: "build", mode: "primary" }],
};

const slashCommandCatalogFixture: AgentSlashCommandCatalog = {
  commands: [
    {
      id: "review",
      trigger: "review",
      title: "review",
      description: "Review current changes",
      source: "command",
      hints: ["$ARGUMENTS"],
    },
  ],
};

const skillCatalogFixture: AgentSkillCatalog = {
  skills: [
    {
      id: "review",
      name: "review",
      path: "/repo/.agents/skills/review/SKILL.md",
      title: "Review",
    },
  ],
};

const subagentCatalogFixture: AgentSubagentCatalog = {
  subagents: [
    {
      id: "reviewer",
      name: "reviewer",
      label: "Reviewer",
    },
  ],
};

const runtimeCatalogFixture: AgentRuntimeCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: { status: "available", catalog: catalogFixture },
  slashCommands: { status: "available", catalog: slashCommandCatalogFixture },
  skills: { status: "available", catalog: skillCatalogFixture },
  subagents: { status: "available", catalog: subagentCatalogFixture },
};

const fileSearchResultsFixture: AgentFileSearchResult[] = [
  {
    id: "src/main.ts",
    path: "src/main.ts",
    name: "main.ts",
    kind: "code",
  },
];

type RuntimeCatalogHostClient = Parameters<typeof createHostRuntimeCatalogOperations>[0];

const createHostClient = (
  overrides: Partial<RuntimeCatalogHostClient> = {},
): RuntimeCatalogHostClient => ({
  agentRuntimeLoadCatalog: async () => runtimeCatalogFixture,
  agentRuntimeSearchFiles: async () => fileSearchResultsFixture,
  ...overrides,
});

const createOperations = (hostClient: RuntimeCatalogHostClient) =>
  createHostRuntimeCatalogOperations(hostClient);

describe("runtime-catalog", () => {
  test("loads the combined runtime catalog from runtime coordinates", async () => {
    const agentRuntimeLoadCatalog = mock(async () => runtimeCatalogFixture);
    const operations = createOperations(
      createHostClient({
        agentRuntimeLoadCatalog,
      }),
    );

    await expect(
      operations.loadRuntimeCatalog({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
      }),
    ).resolves.toEqual(runtimeCatalogFixture);
    expect(agentRuntimeLoadCatalog).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/tmp/repo/worktree",
    });
  });

  test("propagates host catalog failures", async () => {
    const agentRuntimeLoadCatalog = mock(async () => {
      throw new Error("No live repo runtime found for repo '/tmp/repo' and runtime 'opencode'.");
    });
    const operations = createOperations(
      createHostClient({
        agentRuntimeLoadCatalog,
      }),
    );

    await expect(
      operations.loadRuntimeCatalog({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
      }),
    ).rejects.toThrow("No live repo runtime found for repo '/tmp/repo' and runtime 'opencode'.");
  });

  test("loads repo file search from runtime working-directory coordinates", async () => {
    const agentRuntimeSearchFiles = mock(async () => fileSearchResultsFixture);
    const operations = createOperations(
      createHostClient({
        agentRuntimeSearchFiles,
      }),
    );

    await expect(
      operations.loadRepoRuntimeFileSearch(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/tmp/repo/worktree",
        },
        "src",
      ),
    ).resolves.toEqual(fileSearchResultsFixture);
    expect(agentRuntimeSearchFiles).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/tmp/repo/worktree",
      query: "src",
    });
  });
});

import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createAgentTextGenerationService } from "./agent-text-generation-service";

test.each([
  { providerId: "claude", modelId: "disabled" },
  { providerId: "claude", modelId: "model-alias" },
  { providerId: "stale", modelId: "disabled" },
  { providerId: "stale", modelId: "model-alias" },
])(
  "text and structured naming reject $providerId/$modelId on the chosen profile",
  async ({ providerId, modelId }) => {
    const adapter = createAgentSessionRuntimeAdapterTestDouble(
      {
        runtimeId: "rt",
        runtimeKind: "claude",
        runtimeProfileId: "work",
      },
      {
        queries: {
          ...unexpectedRuntimeQueries,
          loadRuntimeCatalog: (input) =>
            Effect.sync(() => {
              expect(input).toMatchObject({ runtimeProfileId: "work", workingDirectory: "/repo" });
              return {
                models: {
                  status: "available" as const,
                  catalog: {
                    models: [
                      {
                        id: "disabled",
                        providerId: "claude",
                        providerName: "Provider",
                        modelId: "disabled",
                        modelName: "Disabled",
                        aliases: ["model-alias"],
                        variants: [],
                      },
                      {
                        id: "enabled",
                        providerId: "claude",
                        providerName: "Claude",
                        modelId: "enabled",
                        modelName: "Enabled",
                        variants: [],
                      },
                    ],
                    defaultModelsByProvider: {},
                  },
                },
              };
            }),
        },
      },
    );
    const firstStartWaits: boolean[] = [];
    const service = createAgentTextGenerationService({
      runtimeRegistry: {
        requireReady: (_profileId, options) => {
          firstStartWaits.push(options?.waitForFirstStart === true);
          return Effect.succeed({
            runtimeId: "rt",
            kind: "claude",
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND.claude,
            runtimeRoute: { type: "local_http", endpoint: "http://localhost:1234" },
            startedAt: "2026-09-07T10:00:00Z",
          });
        },
      },
      adapterRegistry: { resolveForScope: () => Effect.succeed(adapter) },
      readModelPreferences: (kind, id) =>
        Effect.succeed({
          name: "Team",
          disabledModels:
            kind === "claude" && id === "work"
              ? [{ providerId: "claude", modelIds: ["disabled"] }]
              : [],
        }),
    });
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      repoPath: "/repo",
      model: {
        runtimeKind: "claude" as const,
        runtimeProfileId: "work",
        providerId,
        modelId,
      },
      instructions: "Choose a title",
      prompt: "Review",
    };
    const reason =
      providerId === "claude"
        ? "disabled in profile “Team”"
        : "enabled Claude model from profile “Team”";
    await expect(Effect.runPromise(service.generate(input))).rejects.toThrow(reason);
    await expect(
      Effect.runPromise(
        service.generateJson({ ...input, answerSchema: z.object({ title: z.string() }) }),
      ),
    ).rejects.toThrow(reason);
    // A start asks for a name while it holds the task gate, so a name does not wait.
    expect(firstStartWaits).toEqual([true, false]);
  },
);

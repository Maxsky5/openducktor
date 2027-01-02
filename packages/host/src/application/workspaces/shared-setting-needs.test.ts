import { expect, test } from "bun:test";
import type { ModelDefaultsLevel } from "@openducktor/contracts";
import { Effect } from "effect";
import { createNamingService } from "../naming/naming-service";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { savedRepoSettings } from "../../test-support/repo-settings-test-doubles";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { readModelDefault } from "./shared-setting-needs";
import { generateChatTitle } from "./workspace-session-naming";

const model = (modelId: string) =>
  ({ runtimeKind: "claude", providerId: "claude", modelId }) as const;
const inheritedModels: ModelDefaultsLevel[] = [
  { runnerId: TEST_RUNNER_ID, defaultModel: model("runner"), agentDefaults: {} },
  {
    runnerId: null,
    namingModel: model("shared-naming"),
    agentDefaults: { build: model("shared-build") },
  },
];

test("a session takes its default from the repository, then the runner, then all runners", async () => {
  const defaultOf = (config: Parameters<typeof repoConfigFixture>[0], levels = inheritedModels) =>
    Effect.runPromise(
      readModelDefault(
        { ...savedRepoSettings(repoConfigFixture(config)), inheritedModels: levels },
        "build",
      ),
    );
  expect(await defaultOf({ defaultModel: model("repository") })).toEqual({
    model: model("repository"),
    settings: "Settings > Repositories > Agents",
  });
  // The runner wins over the role of all runners, because it is the more specific level.
  expect(await defaultOf({})).toEqual({
    model: model("runner"),
    settings: "Settings > Models",
  });
  expect((await defaultOf({}, inheritedModels.slice(1)))?.model).toEqual(model("shared-build"));
  expect(await defaultOf({}, [])).toBeNull();
});

test("a chat title uses the naming model that the repository inherits", async () => {
  const used: string[] = [];
  const titleWith = (levels: ModelDefaultsLevel[]) =>
    Effect.runPromise(
      generateChatTitle(
        {
          service: {
            generate: ({ repoConfig }) =>
              Effect.sync(() => {
                used.push(repoConfig.namingModel?.modelId ?? "none");
                return { status: "timed_out" } as const;
              }),
          } satisfies ReturnType<typeof createNamingService>,
          settings: {
            readRepoSettings: () =>
              Effect.succeed({
                ...savedRepoSettings(repoConfigFixture({})),
                inheritedModels: levels,
              }),
          },
        },
        { workspaceId: "repo", workingDirectory: null },
        Effect.succeed("Fix the login"),
      ),
    );
  expect(await titleWith([])).toEqual({ status: "disabled" });
  await titleWith(inheritedModels);
  expect(used).toEqual(["shared-naming"]);
});

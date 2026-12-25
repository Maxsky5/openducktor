import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  gitProviderTestDouble,
  pullRequestProviderTestDouble,
  workspacePullRequestPassFixture,
} from "../../test-support/pull-request-sync-test-doubles";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import {
  blockSharedSettings,
  savedRepoSettingsReads,
} from "../../test-support/repo-settings-test-doubles";
import { openWorkspacePullRequestPass } from "./workspace-pull-request-pass";

test("a broken settings file fails only the match that needs the default target", async () => {
  const open = {
    record: {
      providerId: "github" as const,
      number: 7,
      url: "https://github.com/openai/openducktor/pull/7",
      state: "open" as const,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    sourceBranch: "odt/a",
    targetBranch: "main",
  };
  const pullRequests = pullRequestProviderTestDouble({ listOpen: () => Effect.succeed([open]) });
  const settings = savedRepoSettingsReads(repoConfigFixture());
  const opening = await Effect.runPromise(
    openWorkspacePullRequestPass(
      {
        gitProviderResolver: { resolve: () => Effect.succeed(gitProviderTestDouble(pullRequests)) },
        workspaceSettingsService: {
          readRepoSettings: (workspace) =>
            settings
              .readRepoSettings(workspace)
              .pipe(Effect.map((read) => blockSharedSettings(read, ["defaultTargetBranch"]))),
        },
      },
      repoConfigFixture().workspaceId,
    ),
  );
  if (!opening.ran) throw new Error(opening.message);
  const { pass } = opening;

  expect(await Effect.runPromise(pass.findOpenForBranch("odt/a", { branch: "release" }))).toEqual(
    open,
  );
  const failure = await Effect.runPromise(Effect.flip(pass.findOpenForBranch("odt/a", null)));
  expect(failure.message).toContain(".openducktor.json is not valid JSON.");
});

test("a stopped early read of the open list does not affect a later read", async () => {
  let reads = 0;
  const pullRequests = pullRequestProviderTestDouble({
    listOpen: () => Effect.suspend(() => (++reads === 1 ? Effect.never : Effect.succeed([]))),
  });
  const pass = workspacePullRequestPassFixture(pullRequests);

  await Effect.runPromise(Effect.scoped(pass.readOpenAhead.pipe(Effect.andThen(Effect.sleep(5)))));
  expect(
    await Effect.runPromise(pass.findOpenForBranch("odt/a", { branch: "main" })),
  ).toBeUndefined();
  expect(reads).toBe(2);
});

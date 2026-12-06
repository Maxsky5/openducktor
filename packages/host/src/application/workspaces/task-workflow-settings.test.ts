import { expect, test } from "bun:test";
import { globalConfigSchema } from "@openducktor/contracts";
import { createReviewTaskWorkflow, reviewTaskRoles } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createSettingsConfigTestDouble } from "../../test-support/service-test-doubles";
import { withConfigCommit, withGlobalConfigCommit } from "../../adapters/config/config-commit";
import { createSqliteRuntimeProfileStore } from "../../adapters/sqlite/sqlite-runtime-profiles-store";
import { withTaskWorkflowSettings } from "./task-workflow-settings";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

test("narrow reads keep workflow defaults and validate the selected workspace", async () => {
  const review = createReviewTaskWorkflow();
  // The host knows only the review roles, so the built-in build role has no owner.
  const workflows = () => Effect.succeed({ latest: [review], roles: reviewTaskRoles });
  const config = globalConfigSchema.parse({ version: 4 });
  const repo = repoConfigFixture({
    agentDefaults: {
      build: { runtimeKind: "codex", providerId: "openai", modelId: "model" },
    },
  });
  const settings = withTaskWorkflowSettings(
    createSettingsConfigTestDouble({
      readConfig: () => Effect.die("A narrow read must not load the full config."),
      readGlobalConfig: () => Effect.succeed(config),
      readRepoConfig: () => Effect.succeed(repo),
      readRepoConfigByRepoPath: () => Effect.succeed(repo),
    }),
    workflows,
  );

  const global = await Effect.runPromise(settings.readGlobalConfig());
  expect(global?.autopilot.rules).toContainEqual({
    workflowId: review.definition.id,
    eventId: "reviewRejected",
    actionIds: [],
  });
  for (const read of [
    settings.readRepoConfig("repo"),
    settings.readRepoConfigByRepoPath("/repo"),
  ]) {
    const result = await Effect.runPromise(Effect.result(read));
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure")
      expect(result.failure).toMatchObject({
        field: "workspaces.repo.agentDefaults.build",
      });
  }
});

test("workspace preference writes reject unknown workflow roles before saving", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-workflow-preferences-"));
  const configPath = path.join(root, "config.json");
  const config = globalConfigSchema.parse({
    version: 4,
    workspaces: {
      repo: repoConfigFixture(),
    },
  });
  const fixture = await createSharedSettingsFixture({ configPath, config });
  try {
    const before = await readFile(configPath, "utf8");
    const settings = withTaskWorkflowSettings(fixture.settingsConfig, () =>
      Effect.succeed({
        latest: [createReviewTaskWorkflow()],
        roles: reviewTaskRoles,
      }),
    );
    const result = await Effect.runPromise(
      Effect.result(
        settings.updateWorkspacePreferences("repo", () => ({
          openTaskIds: ["task"],
          activeTask: { taskId: "task", role: "not-a-role" },
        })),
      ),
    );
    expect(result._tag).toBe("Failure");
    expect(await readFile(configPath, "utf8")).toBe(before);
  } finally {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace preference writes keep the stored active role after its role is deleted", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-workflow-preferences-"));
  const configPath = path.join(root, "config.json");
  const config = globalConfigSchema.parse({
    version: 4,
    workspaces: {
      repo: repoConfigFixture({
        agentStudioState: { openTaskIds: ["task"], activeTask: { taskId: "task", role: "gone" } },
      }),
    },
  });
  const fixture = await createSharedSettingsFixture({ configPath, config });
  try {
    const settings = withTaskWorkflowSettings(fixture.settingsConfig, () =>
      Effect.succeed({
        latest: [createReviewTaskWorkflow()],
        roles: reviewTaskRoles,
      }),
    );
    const saved = await Effect.runPromise(
      settings.updateWorkspacePreferences("repo", (workspace) => ({
        ...workspace.agentStudioState,
        openTaskIds: ["task", "other"],
      })),
    );
    expect(saved.agentStudioState).toEqual({
      openTaskIds: ["task", "other"],
      activeTask: { taskId: "task", role: "gone" },
    });
  } finally {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

test("settings config wrappers forward runtimeProfilePlan options through applyConfigChange", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-workflow-profile-plan-"));
  const configPath = path.join(root, "config.json");
  const config = globalConfigSchema.parse({ version: 4, workspaces: {} });
  const fixture = await createSharedSettingsFixture({ configPath, config });
  try {
    const wrapped = withTaskWorkflowSettings(
      withConfigCommit(
        withGlobalConfigCommit(fixture.settingsConfig, () => Effect.void),
        () => Effect.void,
      ),
      () => Effect.succeed({ latest: [createReviewTaskWorkflow()], roles: reviewTaskRoles }),
    );
    const commit = await Effect.runPromise(
      wrapped.applyConfigChange((current) => current, [], {
        runtimeProfilePlan: {
          create: [
            {
              id: "claude-work",
              runtimeKind: "claude",
              name: "Work",
              enabled: true,
              executablePath: "/usr/local/bin/claude",
              loginFolder: "/tmp/claude-work",
              arguments: [],
              environment: [{ name: "ENV_FLAG", secret: false, value: "work" }],
              createdAt: 1000,
            },
          ],
          update: [],
          remove: [],
        },
      }),
    );
    expect(commit.shared).toBe("saved");
    const store = createSqliteRuntimeProfileStore(fixture.manager);
    const saved = await Effect.runPromise(store.getById("claude-work"));
    expect(saved?.name).toBe("Work");
    expect(saved?.loginFolder).toBe("/tmp/claude-work");
  } finally {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

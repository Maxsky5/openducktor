import { afterEach, describe, expect, test } from "bun:test";
import { workspaceSessionSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { createServerReadRequests } from "../../../interface/runner-link/server/server-read-requests";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { serverConfigOf } from "../../../config/server-settings";
import { HostResourceError, SettingsFileError } from "../../../effect/host-errors";
import { openTestRunnerLink, type TestRunnerLink } from "../../../test-support/test-runner-link";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  createRunnerSettingsTestDouble,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import {
  unservedRunnerOperations,
  ignoreSessionFacts,
  unservedServerRequests,
} from "../../../test-support/runner-link-stubs";
import {
  createServerAgentRuntimesReader,
  createServerSettingsConfigReads,
  createServerTaskReads,
  createServerWorkspaceSessionReads,
  createServerWorkspaceSettingsReads,
} from "./server-reads";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { createWorktreeBases } from "../../../application/runner-steps/worktrees/worktree-locations";

const repoConfig = repoConfigFixture({
  branchPrefix: "shared/",
  worktreeCopyPaths: [".env"],
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
});
// The server keeps no checkout and no runtime machine value. The runner joins its own.
const serverConfig = serverConfigOf({
  ...createDefaultGlobalConfig(),
  workspaces: { repo: repoConfig },
});
const { checkouts: _checkout, ...serverRepo } = repoConfig;
/** The runner store of the runner: the checkout of `repo` and an enabled Codex. */
const runnerCheckouts = createWorkspaceCheckoutsTestDouble([
  { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
]);
/** The paths of the runner, which resolve the worktree bases of its checkouts. */
const runnerPaths = createMachinePathsTestDouble({
  defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
  resolveConfiguredPath: (value) => value,
});
const runnerLocal = {
  store: {
    checkouts: runnerCheckouts,
    runnerSettings: createRunnerSettingsTestDouble(
      runnerCheckouts,
      new Map([["codex", { enabled: true, executablePath: "/bin/codex" }]]),
      runnerPaths,
    ),
  },
  worktreeBases: createWorktreeBases(runnerPaths),
};
const session = workspaceSessionSchema.parse({
  id: "session-1",
  runtimeKind: "codex",
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "thread-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: "Chat",
  targetBranch: null,
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
});
const settingsFileError = new SettingsFileError({
  reason: "invalid",
  path: "/config/config.json",
  message: "Correct config.json and restart OpenDucktor.",
});
const missingTask = new HostResourceError({
  resource: "task",
  operation: "task.get",
  message: "Task task-9 does not exist.",
});

/** The workspace scopes that each ownership read got on the server. */
const ownershipScopes: unknown[] = [];

const serverReads = createServerReadRequests(
  {
    readWorkspaceCatalogSnapshot: () =>
      Effect.succeed({
        catalogRevision: 3,
        workspaces: [serverRepo],
        workspaceOrder: ["repo"],
        activeWorkspace: "repo",
      }),
    readConfig: (workspaceIds) =>
      workspaceIds?.includes("broken")
        ? Effect.fail(settingsFileError)
        : Effect.succeed(serverConfig),
    readGlobalConfig: () => Effect.succeed(serverConfig),
    readRepoConfig: (workspaceId) => Effect.succeed(workspaceId === "repo" ? serverRepo : null),
  },
  {
    taskStore: {
      getTask: ({ taskId }) =>
        taskId === "task-9"
          ? Effect.fail(missingTask)
          : Effect.die(new Error("The test reads only task-9.")),
    },
    taskOwnership: {
      listTaskDirectoriesForWorktreeOwnership: (input) => {
        ownershipScopes.push(input.workspaces);
        return Effect.succeed([
          { workspaceId: "repo", taskId: "task-1", title: "Task", sessionDirectories: ["/wt"] },
        ]);
      },
    },
    workspaceSessionStore: {
      get: () => Effect.succeed(session),
      listForWorktreeOwnership: () =>
        Effect.succeed([
          {
            workspaceId: "repo",
            workingDirectory: "/wt",
            id: session.id,
            runtimeKind: session.runtimeKind,
            externalSessionId: session.externalSessionId,
            generatedTitle: null,
            manualTitle: "Chat",
            archivedAt: null,
          },
        ]),
    },
  },
  TEST_RUNNER_ID,
  () => Effect.succeed(new Set(["repo"])),
);

const links: TestRunnerLink[] = [];
afterEach(() => {
  for (const link of links.splice(0)) link.close();
  ownershipScopes.length = 0;
});

/** The server port of a runner whose server serves the server reads. */
const openServer = async (requests = serverReads) => {
  const link = await openTestRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({
      operations: unservedRunnerOperations(),
      invokeCommand: () => Promise.reject(new Error("The test relays no command.")),
    }),
    serverSide: () => ({
      requests: { ...unservedServerRequests(), ...requests },
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: ignoreSessionFacts,
    }),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  links.push(link);
  return link.runnerEnd.server;
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
describe("server reads of the runner services", () => {
  test("joins the saved settings of a workspace with the checkout of the runner", async () => {
    const settings = createServerWorkspaceSettingsReads(await openServer(), runnerLocal);

    const read = await run(settings.getLocalRepoConfig({ workspaceId: "repo" }));

    expect(read).toMatchObject({ workspaceId: "repo", checkouts: repoConfig.checkouts });
    expect(read).not.toHaveProperty("branchPrefix");
    expect(read).not.toHaveProperty("worktreeCopyPaths");
    const catalog = await run(settings.getWorkspaceCatalog());
    expect(catalog.catalogRevision).toBe(3);
    expect(catalog.openWorkspaces).toMatchObject([
      {
        workspaceId: "repo",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
      },
    ]);
  });

  test("reads version 1 favorites that predate multiple runners", async () => {
    const favorite = { runtimeKind: "codex" as const, providerId: "provider", modelId: "same-id" };
    const server = await openServer({
      ...serverReads,
      "settings.configRead": () =>
        Effect.succeed({ ...serverConfig, agentModelFavorites: [favorite] }),
    });
    const config = await run(createServerSettingsConfigReads(server, runnerLocal).readConfig());
    expect(config.agentModelFavorites).toEqual([{ ...favorite, runnerId: TEST_RUNNER_ID }]);
  });

  test("joins the settings and the catalog with the runner values, and reads runtime policies", async () => {
    const server = await openServer();
    const settingsConfig = createServerSettingsConfigReads(server, runnerLocal);

    const config = await run(settingsConfig.readConfig());
    expect(config.workspaces.repo?.checkouts).toEqual(repoConfig.checkouts);
    expect(config.agentRuntimes.codex).toMatchObject({
      enabled: true,
      executablePath: "/bin/codex",
    });
    expect(config.agentRuntimes.claude).toMatchObject({ enabled: false, executablePath: "" });
    expect(await run(settingsConfig.readWorkspaceCatalogSnapshot())).toMatchObject({
      catalogRevision: 3,
      workspaceOrder: ["repo"],
      activeWorkspace: "repo",
      workspaces: [{ workspaceId: "repo", checkouts: repoConfig.checkouts }],
    });
    expect(await run(createServerAgentRuntimesReader(server).readAgentRuntimes())).toEqual(
      serverConfig.agentRuntimes,
    );
  });

  test("reads task and Workspace Session ownership with only the workspace IDs", async () => {
    const server = await openServer();
    const workspaces = [{ workspaceId: "repo", name: "Repo", repoPath: "/repo" }];

    const tasks = await run(
      createServerTaskReads(server).listTaskDirectoriesForWorktreeOwnership({ workspaces }),
    );
    const sessions = createServerWorkspaceSessionReads(server);

    expect(tasks).toEqual([
      { workspaceId: "repo", taskId: "task-1", title: "Task", sessionDirectories: ["/wt"] },
    ]);
    expect(ownershipScopes).toEqual([[{ workspaceId: "repo" }]]);
    expect(await run(sessions.listForWorktreeOwnership({ workspaces }))).toMatchObject([
      { workspaceId: "repo", id: "session-1", workingDirectory: "/wt" },
    ]);
    expect(await run(sessions.get({ workspaceId: "repo", sessionId: "session-1" }))).toEqual(
      session,
    );
  });
});

import { afterEach, expect, test } from "bun:test";
import {
  type HostCommandInputRecord,
  RELAYED_RUNNER_COMMANDS,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../agent-sessions/live-session-adapter-registry";
import { createDeniedToolPartRecords } from "../../../application/agent-sessions/denied-tool-part-records";
import { createAgentRuntimeQueryService } from "../../../application/runtimes/agent-runtime-query-service";
import { createClientRuntimeQueries } from "../../../application/runtimes/client-runtime-queries";
import { createRuntimeQueryAdapters } from "../../../application/runtimes/runtime-query-adapters";
import { createWorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import { createMemoryAgentSessionTurnStore } from "../../../ports/agent-session-turn-store.test-support";
import { countRunnerOperations } from "../../../test-support/counting-runner-port";
import { serverRepoConfigFixture } from "../../../test-support/repo-config-fixture";
import { openRunnerCoreLink, type RunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import {
  createRunnerSettingsTestDouble,
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { unexpectedRuntimeQueries } from "../../../test-support/runtime-query-test-doubles";
import {
  createAgentSessionRuntimeAdapterTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
} from "../../../test-support/service-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { createServerRunnerPorts } from "./remote-runner-ports";

// A remote runner pays one network round trip for each runner operation or relayed command. This
// test bounds the round trips of the reads that the UI makes most often.

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const BRANCH = { name: "feature", detached: false, revision: "def" };
const NO_CHANGES = { fileStatuses: [], fileDiffs: [] };
const session = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};
const runtime = {
  runtimeId: "runtime-1",
  kind: "opencode" as const,
  runtimeProfileId: "opencode",
  runtimeRoute: { type: "local_http" as const, endpoint: "http://127.0.0.1:7777" },
  startedAt: "2026-12-11T10:00:00.000Z",
  descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
};

/**
 * A server whose runner core has the checkout `/repo`, one ready OpenCode runtime, and the
 * session `session-1` of the build role of task `task-1`.
 */
const openServer = async () => {
  const checkouts = createWorkspaceCheckoutsTestDouble([
    { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
  ]);
  const paths = { defaultWorktreeBasePath: (workspaceId: string) => `/worktrees/${workspaceId}` };
  const adapters = createLiveSessionAdapterRegistry();
  await Effect.runPromise(
    adapters.register(
      createAgentSessionRuntimeAdapterTestDouble(
        { runtimeKind: "opencode", runtimeProfileId: "opencode", runtimeId: runtime.runtimeId },
        {
          readSnapshot: (ref) => Effect.succeed({ type: "missing" as const, ref }),
          queries: {
            ...unexpectedRuntimeQueries,
            resolveSessionParent: () => Effect.succeed(null),
            loadSessionHistory: () => Effect.succeed([]),
          },
        },
      ),
    ),
  );
  const resolveSessionProfileId = () => Effect.succeed(null);
  const firstStartWaits: string[] = [];
  const link = await openRunnerCoreLink(
    {
      git: createGitPortTestDouble({
        canonicalizePath: (path) => Effect.succeed(path),
        isGitRepository: () => Effect.succeed(true),
        readCheckout: (directory) =>
          Effect.succeed({ root: directory, commonDirectory: "/repo/.git" }),
        isRegisteredWorktree: () => Effect.succeed(true),
        getCurrentBranch: () => Effect.succeed(BRANCH),
        referenceExists: () => Effect.succeed(true),
        getLocalChanges: () =>
          Effect.succeed({
            currentBranch: BRANCH,
            fileStatuses: [],
            unstaged: NO_CHANGES,
            staged: NO_CHANGES,
            conflicted: NO_CHANGES,
            upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
          }),
        getWorktreeStatusData: () =>
          Effect.succeed({
            currentBranch: BRANCH,
            fileStatuses: [],
            fileDiffs: [],
            targetAheadBehind: { ahead: 0, behind: 0 },
            upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
          }),
      }),
      filesystem: createFilesystemPortTestDouble({ canonicalize: (path) => Effect.succeed(path) }),
      paths: createMachinePathsTestDouble(paths),
      store: createRunnerStoreTestPorts({
        checkouts,
        runnerSettings: createRunnerSettingsTestDouble(checkouts, new Map(), paths),
      }),
    },
    () =>
      testRunnerLiveDeps({
        // SAFETY: the reads call no live session operation, so the runner never reads the live state.
        live: {} as Parameters<typeof testRunnerLiveDeps>[0]["live"],
        resolveSessionProfileId,
        adapterRegistry: adapters,
        runtimeRegistry: {
          status: () => Effect.succeed(null),
          requireReady: (_profileId, options) =>
            Effect.sync(() => {
              if (options?.waitForFirstStart) firstStartWaits.push("wait");
              return runtime;
            }),
          probeSessionStatus: () => Effect.die(new Error("The test probes no session.")),
          stopSession: () => Effect.die(new Error("The test stops no session.")),
        },
        queryAdapters: createRuntimeQueryAdapters({
          adapterRegistry: adapters,
          deniedToolParts: createDeniedToolPartRecords(),
          resolveSessionProfileId,
        }),
      }),
  );
  links.push(link);
  const counted = countRunnerOperations(link);
  const ports = createServerRunnerPorts({ ...link, ...counted });
  const repo = serverRepoConfigFixture({ workspaceId: "repo" });
  const config = { ...createDefaultGlobalConfig(), workspaces: { repo } };
  const router = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(
      counted,
      RELAYED_RUNNER_COMMANDS.filter((name) => name.startsWith("git_")),
    ),
  });
  const serviceQueries = createAgentRuntimeQueryService({
    reads: ports.runtimes.queryReads,
    settingsConfig: { readRepoConfig: () => Effect.succeed(repo) },
    sessionTurns: ports.sessionFacts.withJournalTurnReads(
      createMemoryAgentSessionTurnStore().store,
    ),
    taskReader: {
      getTaskMetadata: () =>
        Effect.succeed({
          artifacts: {},
          agentSessions: [
            {
              ...session,
              runtimeProfileId: "opencode",
              role: "build",
              startedAt: "2026-12-11T10:00:00.000Z",
              selectedModel: null,
            },
          ],
        }),
    },
  });
  const queries = createClientRuntimeQueries(serviceQueries, ports.runtimes.registry);
  const settings = createWorkspaceSettingsService(
    createSettingsConfigTestDouble({ readConfig: () => Effect.succeed(config) }),
    { ...ports, runnerId: TEST_RUNNER_ID },
    () => Effect.die(new Error("The test reads no workflow settings.")),
    ports.repositoryFiles,
    ports.runtimeProfiles,
  );
  const git = (command: string, args: HostCommandInputRecord) =>
    router.dispatch(command, {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      workingDir: "/worktree",
      ...args,
    });
  return { counted, firstStartWaits, git, queries, settings };
};

type Server = Awaited<ReturnType<typeof openServer>>;

const readHistory = ({ queries }: Server) =>
  queries.loadSessionHistory({
    ...session,
    runtimePolicy: { kind: "opencode" },
    sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  });

test.each<[string, number, (server: Server) => Effect.Effect<unknown, unknown>]>([
  [
    "Git panel load",
    4,
    ({ git }) =>
      Effect.all([
        git("git_get_current_branch", {}),
        git("git_comparison_target_get", { target: { branch: "main", remote: "origin" } }),
        git("git_get_local_changes", {}),
        git("git_get_worktree_status", { targetBranch: "origin/main", diffScope: "target" }),
      ]),
  ],
  // The first read of a client also waits for the first start of the runtime.
  ["first session history read", 3, readHistory],
  ["workspace list", 1, ({ settings }) => settings.listWorkspaces()],
])("a %s takes at most %d runner round trips", async (_read, maxRoundTrips, read) => {
  const server = await openServer();

  await Effect.runPromise(read(server));

  expect(server.counted.operations.length).toBeLessThanOrEqual(maxRoundTrips);
});

test("a later session history read takes at most 2 runner round trips", async () => {
  const server = await openServer();
  await Effect.runPromise(readHistory(server));
  server.counted.operations.length = 0;

  await Effect.runPromise(readHistory(server));

  expect(server.counted.operations.length).toBeLessThanOrEqual(2);
  expect(server.firstStartWaits).toEqual(["wait"]);
});

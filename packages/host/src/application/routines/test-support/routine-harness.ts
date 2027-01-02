import { onTestFinished } from "bun:test";
import type {
  AgentSessionLiveSnapshot,
  HostRuntimeStatus,
  RoutineSettings,
  WorkspaceSession,
  WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import { RUNNER_DURABLE_JOURNAL } from "@openducktor/contracts/runner-link";
import { Clock, Effect, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { createSqliteRoutineStore } from "../../../adapters/sqlite/sqlite-routine-store";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import { HostOperationError } from "../../../effect/host-errors";
import { createOperationGuard } from "../../../infrastructure/local-ipc/operation-guard";
import { liveSessionSnapshot } from "../../../test-support/live-session-fixture";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { savedRepoSettingsReads } from "../../../test-support/repo-settings-test-doubles";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import { createTestRunnerConnection } from "../../../test-support/test-runner";
import { workspaceSessionRecord } from "../../../test-support/workspace-session-fixture";
import type { HostWorkspaceSessionLaunch } from "../../workspaces/workspace-session-launch-service";
import type { RoutineProblem } from "../routine-runner";
import { createRoutineService, type RoutineService } from "../routine-service";

const workspaceId = "fairnest";
const repoPath = "/repos/Fair Nest";

export const routineSettings = (overrides: Partial<RoutineSettings> = {}): RoutineSettings => ({
  name: "Morning review",
  prompt: "Review the changes of yesterday.",
  schedule: { kind: "daily", time: "08:00", timeZone: "UTC" },
  model: { runtimeKind: "claude", providerId: "claude", modelId: "opus", variant: "high" },
  runnerId: TEST_RUNNER_ID,
  workLocation: "new_worktree",
  targetBranch: { remote: "origin", branch: "main" },
  customAgentRoleId: null,
  sessionsToKeep: 5,
  ...overrides,
});

const acceptedMessage: NonNullable<WorkspaceSessionLaunchResult["acceptedMessage"]> = {
  type: "command_accepted",
  commandName: "review",
};

/** Keeps the type of a state that a test changes. */
const runtimeState = (state: HostRuntimeStatus["state"]): HostRuntimeStatus["state"] => state;

type Launch = (
  request: HostWorkspaceSessionLaunch & { sessionId: string },
) => Effect.Effect<Partial<WorkspaceSessionLaunchResult>>;

/** The live sessions that one host sees, by native ID. */
type LiveView = Map<string, Partial<AgentSessionLiveSnapshot>>;

/**
 * The Routine service on a real host database with a test clock. The runner, its live sessions, and
 * the session launch are in memory.
 */
export const createRoutineHarness = async (now: string) => {
  const database = await createSqliteTaskStoreHarness();
  onTestFinished(database.cleanup);
  const clock = ManagedRuntime.make(TestClock.layer());
  const run = <A, E>(effect: Effect.Effect<A, E>) => clock.runPromise(effect);
  await run(TestClock.setTime(Date.parse(now)));
  const testClock = await run(Clock.clockWith(Effect.succeed));

  const store = createSqliteRoutineStore(database.withHostDatabase);
  const sessions = createSqliteWorkspaceSessionStore(database);
  const ownershipScope = { catalogRevision: 0, workspaces: [database.scope] };
  // The saved Routines refer to a registered runner and an open workspace.
  const sql = (statement: string) =>
    run(
      database.withHostDatabase("test.sql", (session) =>
        session.execute((db) => db.run(statement), "test.sql"),
      ),
    );
  const runners = createTestRunnerRegistry(
    [{ runnerId: TEST_RUNNER_ID, workspaceId }],
    undefined,
    () => ({ displayName: "Desk Mac" }),
  );
  const connection = {
    ...createTestRunnerConnection(),
    capabilities: [RUNNER_DURABLE_JOURNAL],
  };
  const connectRunner = () =>
    run(
      runners
        .attach(connection, { appVersion: "1.0.0", platform: "linux" })
        .pipe(Effect.andThen(runners.setStatus(connection, "online"))),
    );
  await connectRunner();
  const live: LiveView = new Map();
  const plannedResumes = new Set<string>();
  const launches: HostWorkspaceSessionLaunch[] = [];
  const problems: RoutineProblem[] = [];
  const health: (string | null)[] = [];
  const archived: string[] = [];
  /** The sessions that a cleanup kept, because another host sees work in them. */
  const keptForPeer: string[] = [];
  const snoozed = new Set<string>();
  const nativeId = (sessionId: string) => `native-${sessionId}`;
  const state = {
    harness: runtimeState("ready"),
    /** Runs when a check of a due time reads the harness. */
    readHarness: (): Effect.Effect<void> => Effect.void,
    /** Runs before the other hosts answer. */
    askPeers: (): Effect.Effect<void, HostOperationError> => Effect.void,
    /** What the archive of a session does. */
    archive: (_sessionId: string): Effect.Effect<boolean, HostOperationError> =>
      Effect.succeed(true),
    /** A started run saves its session, as a real launch does. */
    launch: ({ sessionId }: { sessionId: string }): ReturnType<Launch> =>
      saveSession(sessionId).pipe(Effect.as({ sessionId, acceptedMessage })),
  };

  const saveSession = (sessionId: string, overrides: Partial<WorkspaceSession> = {}) =>
    sessions
      .create({
        ...database.scope,
        ownershipScope,
        session: workspaceSessionRecord(sessionId, {
          runtimeKind: "claude",
          externalSessionId: nativeId(sessionId),
          executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
          ...overrides,
        }),
      })
      .pipe(Effect.orDie);

  const settings = savedRepoSettingsReads(
    repoConfigFixture({
      workspaceId,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    }),
  );
  const listCustomAgentRoles = () =>
    Effect.succeed([{ id: "role-1", name: "Reviewer", systemPrompt: "Review." }]);
  const tryGuard = createOperationGuard(database.configDir);
  const hosts: RoutineService[] = [];
  /** Each host has its own live sessions. By default, a second host sees the ones of the first. */
  const createService = (live: LiveView) => {
    const service: RoutineService = createRoutineService({
      store,
      sessions,
      tryGuard,
      registry: runners.registry,
      settings: { ...settings, listCustomAgentRoles },
      readModelPreferences: () => Effect.succeed({ name: "Default" }),
      queries: {
        loadRuntimeCatalog: () =>
          Effect.succeed({
            models: {
              status: "available",
              catalog: {
                models: [
                  {
                    id: "claude/opus",
                    providerId: "claude",
                    providerName: "Claude",
                    modelId: "opus",
                    modelName: "Opus",
                    variants: ["low", "high"],
                  },
                ],
                defaultModelsByProvider: {},
              },
            },
          }),
      },
      runtime: {
        status: () =>
          Effect.map(state.readHarness(), () => ({
            kind: "claude" as const,
            enabled: true,
            configuredExecutablePath: "claude",
            effectiveExecutablePath: null,
            version: null,
            state: state.harness,
            trigger: null,
            runtimeId: null,
            startedAt: null,
            updatedAt: "2027-01-01T00:00:00.000Z",
            failure: null,
            revision: 0,
          })),
      },
      git: {
        referenceExists: (_path, reference) =>
          Effect.succeed(reference === "refs/remotes/origin/main"),
      },
      loadCatalog: () => Effect.succeed({}),
      findEntry: () => Effect.succeed(null),
      live: {
        read: (ref) =>
          Effect.sync(() => {
            const snapshot = live.get(ref.externalSessionId);
            return snapshot
              ? { type: "live", session: liveSessionSnapshot(ref, snapshot) }
              : { type: "missing", ref };
          }),
        hasScheduledAutoResume: (ref) =>
          Effect.sync(() => plannedResumes.has(ref.externalSessionId)),
      },
      subagents: { hasWork: () => false },
      launches: {
        launch: (request) =>
          Effect.gen(function* () {
            launches.push(request);
            const sessionId = request.sessionId!;
            const result = yield* state.launch({ ...request, sessionId });
            return { workspaceId, status: "completed" as const, ...result };
          }),
      },
      archives: {
        hasUnfinishedWork: ({ sessionId }) => Effect.succeed(live.has(nativeId(sessionId))),
        archiveFinished: ({ sessionId }) =>
          Effect.gen(function* () {
            if (!(yield* state.archive(sessionId))) return null;
            const session = yield* sessions.archive({ workspaceId, sessionId, archivedAt: 1 });
            archived.push(sessionId);
            return session;
          }),
      },
      peerWork: {
        findBlockingSession: (ref) =>
          Effect.gen(function* () {
            yield* state.askPeers();
            for (const host of hosts)
              if (host !== service) {
                const reason = yield* host.localWork.findBlockingSession(ref);
                if (reason) return reason;
              }
            return null;
          }).pipe(
            Effect.mapError(
              (cause) =>
                new HostOperationError({ operation: "test.peers", message: cause.message, cause }),
            ),
          ),
        isSessionBusy: (ref) =>
          Effect.gen(function* () {
            for (const host of hosts)
              if (host !== service && (yield* host.localWork.isSessionBusy(ref))) {
                keptForPeer.push(ref.sessionId);
                return true;
              }
            return false;
          }).pipe(Effect.orDie),
      },
      readMergedHead: () => Effect.succeed(null),
      isSnoozed: ({ sessionId }) => snoozed.has(sessionId),
      publishSession: () => Effect.void,
      publish: () => {},
      notifyProblem: (_workspaceId, problem) => problems.push(problem),
      ignoreLaunchFailure: () => {},
      reportHealth: (message) => health.push(message),
    });
    hosts.push(service);
    return service;
  };
  const service = createService(live);
  onTestFinished(async () => {
    await run(service.dispose());
    await clock.dispose();
  });

  const ref = (routineId: string) => ({ workspaceId, routineId });
  return {
    workspaceId,
    settings: { ...settings, listCustomAgentRoles },
    database,
    store,
    sessions,
    service,
    createService: (view: LiveView = live) => createService(view),
    run,
    /** Gives the test clock to work that another runtime runs. */
    onTestClock: <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.provideService(effect, Clock.Clock, testClock),
    sql,
    runners,
    live,
    plannedResumes,
    launches,
    problems,
    health,
    archived,
    keptForPeer,
    snoozed,
    state,
    saveSession,
    nativeId,
    ref,
    start: () => run(service.initialize()),
    create: (overrides: Partial<RoutineSettings> = {}) =>
      run(service.create({ workspaceId, settings: routineSettings(overrides) })),
    goTo: (instant: string) => run(TestClock.setTime(Date.parse(instant))),
    disconnectRunner: () => run(runners.detached(connection)),
    connectRunner,
    /** The runs of a Routine as `due time result reason`, oldest first. */
    results: async (routineId: string) =>
      (await run(service.listRuns(ref(routineId))))
        .map(({ dueAt, result, reason }) =>
          [dueAt?.slice(0, 16) ?? "manual", result, reason?.code].filter(Boolean).join(" "),
        )
        .reverse(),
  };
};

import { onTestFinished } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Effect } from "effect";
import { type RunnerSummary } from "@openducktor/contracts";
import {
  type TerminalPtyPort,
  createNodeHeadlessServer,
  createNodeStandaloneRunner,
  createSourceRuntimeDistribution,
} from "@openducktor/host";
import { HostDependencyError } from "../../host/src/effect/host-errors";
import { createBrowserEngineTestDouble } from "../../host/src/test-support/browser-engine-test-double";
import { initGitRepository } from "../../host/src/test-support/git-repository-fixture";
import { BufferedHostEventBus } from "./host-event-bus";
import { createRemoteAccessController } from "./remote-access-controller";
import { memoryApprovalStore } from "./remote-approval.test-support";
import { createRunnerConnector } from "./runner-connector";

const run = Effect.runPromise;
const fail = () => Effect.die("Unexpected machine service call.");

type Failure = { source: "host" | "remote"; cause: unknown };

/** Creates a repository with one commit and returns its canonical path. */
export const createCheckout = async (folder: string) => {
  await mkdir(folder, { recursive: true });
  initGitRepository(folder, "main");
  return realpath(folder);
};

/**
 * Starts a server that accepts runners, and releases it with its runners when the test ends.
 * A background failure fails the test, unless the test takes it with `takeFailure`.
 */
export const createRunnerFixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "odt-network-"));
  const disposers = [() => rm(root, { recursive: true, force: true })];
  const failures: Failure[] = [];
  let reported = Promise.withResolvers<void>();
  const report = (source: Failure["source"]) => (cause: unknown) => {
    failures.push({ source, cause });
    reported.resolve();
    reported = Promise.withResolvers<void>();
  };
  const takeFailure = async () => {
    while (true) {
      const failure = failures.shift();
      if (failure) return failure;
      await reported.promise;
    }
  };
  // A hook keeps the failure of the test body visible next to a cleanup failure. Its time limit
  // covers the shutdown of each runner and server with their databases, workers and sockets.
  onTestFinished(async () => {
    const causes: unknown[] = [];
    for (const dispose of disposers.reverse()) {
      try {
        await dispose();
      } catch (cause) {
        causes.push(cause);
      }
    }
    causes.push(...failures.map(({ cause }) => cause));
    if (causes.length > 0)
      throw new AggregateError(
        causes,
        `The runner fixture has unexpected failures. ${causes.map(String).join(" ")}`,
      );
  }, 10_000);
  const environment = (directory: string) => ({
    configDirScope: "test" as const,
    processEnv: {
      PATH: process.env.PATH,
      // A terminal on Windows starts the shell of ComSpec.
      ComSpec: process.env.ComSpec,
      HOME: root,
      CODEX_HOME: join(root, directory, ".codex"),
      CLAUDE_CONFIG_DIR: join(root, directory, ".claude"),
      XDG_DATA_HOME: join(root, directory, "data"),
      GIT_CONFIG_GLOBAL: join(root, directory, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
      OPENDUCKTOR_CONFIG_DIR: join(root, directory),
    },
    runtimeDistribution: createSourceRuntimeDistribution(resolve(import.meta.dir, "../../..")),
    lifecycleLogger: { info: () => Effect.void, error: () => Effect.void },
    onBackgroundFailure: (error: Error) => Effect.sync(() => report("host")(error)),
  });
  const createEventBus = () => new BufferedHostEventBus({ report: report("remote") });
  const start = async (eventBus = createEventBus()) => {
    const instance = await run(
      createNodeHeadlessServer({
        ...environment("server"),
        eventBus,
        taskEventPublicationReporter: {
          report: ({ cause }) => Effect.sync(() => report("host")(cause)),
        },
      }),
    );
    disposers.push(() => run(instance.dispose()));
    await run(instance.initialize());
    return instance;
  };
  const open = async () => {
    const eventBus = createEventBus();
    const server = await start(eventBus);
    const controller = createRemoteAccessController(
      { ...server, eventBus },
      {
        appVersion: "test",
        shell: "web",
        headless: true,
        approvalStore: Effect.succeed(memoryApprovalStore()),
        logger: { info: () => Effect.void, error: () => Effect.void, success: () => Effect.void },
        reportFailure: report("remote"),
      },
    );
    disposers.push(() => run(controller.close()));
    return { server, controller };
  };
  let { server, controller } = await open();
  const enable = (listenPort: number) =>
    run(controller.enable({ listenPort, listenHost: "127.0.0.1" }));
  const configuration = (await enable(0)).configuration!;
  const restartServer = async () => {
    await run(controller.close());
    await run(server.dispose());
    ({ server, controller } = await open());
    await enable(configuration.listenPort);
    return { server, controller };
  };
  const connector = createRunnerConnector(report("remote"));
  const credentials = new Map<string, string>();
  const progress: string[] = [];
  const launch = async (
    directory: string,
    token?: string,
    terminalPty: TerminalPtyPort = { start: fail },
  ) => {
    const runner = await run(
      createNodeStandaloneRunner({
        ...environment(directory),
        terminalPty,
        processNativeDirectory: "/missing",
        browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
        mcpBridgeDiscoveryMode: "production",
        clientVersion: "runner-test",
        toolDiscovery: {
          discoverTool: (tool) =>
            Effect.fail(
              new HostDependencyError({ dependency: tool, message: "No agent runtime installed." }),
            ),
          resolveTool: fail,
          validateToolPath: (tool, path) =>
            tool === "codex" && path === join(root, directory, "codex")
              ? Effect.succeed({ displayLabel: "Codex", path, sourceCategory: "provided_path" })
              : fail(),
          resolveToolPath: () => Effect.succeed("git"),
        },
        connector,
        status: (line) => progress.push(line),
        ...(token && { server: configuration.publicEndpoint, token }),
        openPersistence: async ({ accountName }) => ({
          save: async (value) => {
            credentials.set(accountName, value);
          },
          delete: async () => credentials.delete(accountName),
          load: async () => credentials.get(accountName) ?? null,
        }),
      }),
    );
    disposers.push(() => run(runner.dispose()));
    return runner;
  };
  const wait = async (runnerId: string, status: RunnerSummary["status"] | "stalled") => {
    const ready = Promise.withResolvers<RunnerSummary>();
    const accept = (rows: RunnerSummary[]) => {
      const row = rows.find((item) => item.runnerId === runnerId);
      if (
        row &&
        (row.status === status ||
          (status === "stalled" && row.status === "recovering" && row.reason))
      )
        ready.resolve(row);
    };
    const stop = server.runners.subscribe((list) => accept(list.runners));
    const timer = setTimeout(
      () =>
        ready.reject(
          new Error(
            `Runner did not reach ${status}. ${progress.join(" ")} ${failures.map(({ cause }) => String(cause)).join(" ")}`,
          ),
        ),
      3000,
    );
    try {
      accept((await run(server.runners.api.list())).runners);
      return await ready.promise;
    } finally {
      stop();
      clearTimeout(timer);
    }
  };
  /** Registers a new runner and waits until it is online. */
  const connect = async (directory: string, terminalPty?: TerminalPtyPort) => {
    const { token } = await run(server.runners.api.issueToken());
    const runner = await launch(directory, token, terminalPty);
    await wait(runner.runnerId, "online");
    return runner;
  };
  return {
    server,
    start,
    restartServer,
    root,
    launch,
    connect,
    connector,
    takeFailure,
    wait,
    configuration,
    enable,
    controller,
    credentials,
  };
};

type Server = Awaited<ReturnType<typeof createRunnerFixture>>["server"];

/** Returns the message of a refused command. */
export const refusal = async (work: Effect.Effect<unknown, Error>) =>
  (await run(Effect.flip(work))).message;

export const attachFolder = (
  server: Server,
  workspaceId: string,
  runnerId: string,
  repoPath: string,
) =>
  server.dispatch("workspace_checkout_attach", {
    workspaceId,
    runnerId,
    source: { kind: "folder", repoPath },
  });

export const register = async (server: Server, runnerId: string, repoPath: string) => {
  const setup = await run(
    server.dispatch("workspace_provider_setup_begin", { runnerId, kind: "folder", repoPath }),
  );
  await run(
    server.dispatch("workspace_provider_setup_commit", {
      setupId: setup.setupId,
      revision: setup.revision,
      workspaceId: "demo",
      workspaceName: "Demo",
      defaultTargetBranch: { branch: "main" },
      agentDefaults: {},
    }),
  );
  return "demo";
};

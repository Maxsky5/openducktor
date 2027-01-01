import { afterEach, describe, expect, test } from "bun:test";
import { admitProcessStarts } from "../../../test-support/runner-link-stubs";
import { Effect } from "effect";
import { openRunnerCoreLink, type RunnerCoreLink } from "../../../test-support/runner-core-link";
import {
  createRunnerLifecycleTestDouble,
  createRunnerWorkspaceToolsTestDouble,
} from "../../../test-support/runner-machine-test-ports";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import type { NodeRunnerLifecyclePorts, NodeRunnerMachinePorts } from "./node-runner-machine-ports";
import { createRemoteWorktreeStart } from "../../../adapters/runner-link/server-side/remote-worktree-start";
import { makePty } from "../../../application/terminals/test-support/terminal-service-harness";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const links: RunnerCoreLink[] = [];
afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const liveDeps = testRunnerLiveDeps({
  // SAFETY: the stop phases read no live session, so the runner never reads the live state.
  live: {} as Parameters<typeof testRunnerLiveDeps>[0]["live"],
  resolveSessionProfileId: () => Effect.die(new Error("The test resolves no profile.")),
});

/** A runner core whose live parts stop without work, and whose lifecycle log goes to `logs`. */
const openRunner = async (
  logs: string[],
  stopImageWorkers: NodeRunnerLifecyclePorts["stopImageWorkers"] = () => Effect.void,
  machine: Partial<NodeRunnerMachinePorts> = {},
  serverRequests: Parameters<typeof openRunnerCoreLink>[2] = {},
) => {
  const link = await openRunnerCoreLink(
    {
      // The runner has no checkout of workspace `repo`, so it uses the default worktree base.
      paths: createMachinePathsTestDouble({
        defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
        join: (...parts) => parts.join("/"),
      }),
      ...machine,
      lifecycle: createRunnerLifecycleTestDouble({
        logger: {
          info: (message) => Effect.sync(() => void logs.push(message)),
          error: (message) => Effect.sync(() => void logs.push(message)),
        },
        stopImageWorkers,
      }),
    },
    () => ({
      ...liveDeps,
      autoResume: { ...liveDeps.autoResume, dispose: () => Effect.void },
      composerPredictions: { ...liveDeps.composerPredictions, dispose: () => Effect.void },
      approval: { ...liveDeps.approval, shutdown: () => Effect.void },
      stopRuntimes: () => Effect.void,
    }),
    serverRequests,
  );
  links.push(link);
  return link;
};

describe("runner stop phases", () => {
  test("stops the runner parts in their order", async () => {
    const logs: string[] = [];
    const link = await openRunner(logs);

    for (const phase of ["lifecycle.quiesce", "lifecycle.stop", "lifecycle.close"] as const)
      expect(await run(link.runner.invoke(phase, {}))).toEqual({
        failedSteps: [],
        loggingFailure: null,
      });

    expect(logs.filter((line) => line.startsWith("Stopping "))).toEqual([
      "Stopping workspace file reads...",
      "Stopping usage limit auto-resume...",
      "Stopping composer predictions...",
      "Stopping workflow approval policy...",
      "Stopping worktree preparations...",
      "Stopping image workers...",
      "Stopping usage index...",
      "Stopping interactive terminals...",
      "Stopping browser tabs...",
      "Stopping active agent runtimes...",
      "Stopping MCP host bridge...",
      "Stopping remote Git fetches...",
      "Stopping branch updates...",
      "Stopping Git read captures...",
      "Stopping runner store...",
    ]);
  });

  test("the stop interrupts a preparation that waits for an action and removes its worktree", async () => {
    const logs: string[] = [];
    const pty = makePty();
    const removed: string[] = [];
    const link = await openRunner(
      logs,
      undefined,
      {
        git: createGitPortTestDouble({
          createWorktree: () => Effect.void,
          canonicalizePath: (path) => Effect.succeed(path),
          isRegisteredWorktree: () => Effect.succeed(true),
          removeWorktree: (_repoPath, worktreePath) =>
            Effect.sync(() => void removed.push(worktreePath)),
          referenceExists: () => Effect.succeed(false),
        }),
        filesystem: createFilesystemPortTestDouble({
          canonicalize: (path) => Effect.succeed(path),
          exists: () => Effect.succeed(false),
          stat: () => Effect.succeed({ isDirectory: true }),
          join: (...parts) => parts.join("/"),
        }),
        worktreeFiles: createWorktreeFilePortTestDouble({
          ensureDirectory: () => Effect.void,
          copyConfiguredPaths: () => Effect.void,
        }),
        workspaceTools: createRunnerWorkspaceToolsTestDouble({ terminalPty: pty.port }),
      },
      admitProcessStarts,
    );
    const preparation = Effect.runPromiseExit(
      createRemoteWorktreeStart(link.runner, Effect.succeed(new Set())).prepareWorkspace({
        workspaceId: "repo",
        sessionId: "session-1",
        actions: {
          items: [
            {
              id: "setup",
              icon: "play",
              name: "setup",
              command: "run setup",
              runOnWorktreeCreate: true,
              waitBeforeAgentStart: true,
            },
          ],
          defaultActionId: null,
        },
        cleanup: "until_failure",
        repoPath: "/repo",
        workingDirectory: "/worktrees/repo/workspace-sessions/chat",
        branch: "odt/chat",
        createBranch: true,
        startPoint: null,
        upstreamRemote: null,
        copyPaths: [],
        checkBranch: false,
      }),
    );
    for (let attempt = 0; attempt < 200 && pty.launches.length === 0; attempt += 1)
      await Bun.sleep(5);
    expect(pty.launches).toHaveLength(1);

    // The action never ends, so only an interrupt of the preparation ends the stop.
    const stopped = await Promise.race([
      run(link.runner.invoke("lifecycle.stop", {})),
      Bun.sleep(2_000).then(() => "still waiting" as const),
    ]);

    expect(stopped).toEqual({ failedSteps: [], loggingFailure: null });
    expect(removed).toEqual(["/worktrees/repo/workspace-sessions/chat"]);
    expect(pty.operations).toContain("terminate");
    expect((await preparation)._tag).toBe("Failure");
  });
});

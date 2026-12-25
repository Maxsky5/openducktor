import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { RELAYED_RUNNER_COMMANDS } from "@openducktor/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostCommandArgs, WorkspaceSession } from "@openducktor/contracts";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import { hostErrorResponse } from "../../../interface/router/host-invoke-failure";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { createDefaultGitRunner } from "../../../infrastructure/git/git-command-runner";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import {
  gitFixtureCommand,
  gitFixtureEnv,
  initGitRepository,
} from "../../../test-support/git-repository-fixture";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";

const links: RunnerCoreLink[] = [];
let repo = "";

beforeAll(async () => {
  repo = await realpath(await mkdtemp(path.join(tmpdir(), "odt-workspace-files-")));
  initGitRepository(repo);
  await writeFile(path.join(repo, "README.md"), "first\n");
});

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

afterAll(async () => {
  await removeTestDirectory(repo);
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const chat = { workspaceId: "repo", sessionId: "chat-1" };

const session = (): WorkspaceSession => ({
  id: chat.sessionId,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  externalSessionId: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: repo },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
});

/**
 * A server router that relays the workspace file commands to a runner core with real files and
 * Git. The server serves the workspace config and the saved chat. `sessionRead` resolves when the
 * runner read the chat.
 */
const openWorkspaceFiles = async () => {
  const sessionRead = Effect.runSync(Deferred.make<void>());
  const sessionReads: (typeof chat)[] = [];
  const link = await openRunnerCoreLink(
    {
      git: createGitCliAdapter({
        runner: createDefaultGitRunner(
          Effect.sync(() => gitFixtureEnv),
          { command: gitFixtureCommand },
        ),
      }),
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: repo, worktreeBasePath: null },
        ]),
      }),
    },
    undefined,
    {
      "settings.repoConfigRead": () =>
        Effect.succeed(
          repoConfigFixture({ checkout: { runnerId: TEST_RUNNER_ID, repoPath: repo } }),
        ),
      "workspaceSessions.get": (input) =>
        Effect.sync(() => sessionReads.push(input)).pipe(
          Effect.andThen(Deferred.succeed(sessionRead, undefined)),
          Effect.as(session()),
        ),
    },
  );
  links.push(link);
  const server = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link, RELAYED_RUNNER_COMMANDS),
  });
  const args = (input: Exclude<HostCommandArgs, undefined>) => ({
    runnerId: TEST_RUNNER_ID,
    ...input,
  });
  return {
    link,
    sessionRead,
    sessionReads,
    invoke: (command: string, input: Exclude<HostCommandArgs, undefined>) =>
      run(server.dispatch(command, args(input))),
    /** The error response that the client gets for a failed command. */
    failure: async (command: string, input: Exclude<HostCommandArgs, undefined>) => {
      const failure = await run(Effect.flip(server.dispatch(command, args(input))));
      // The server keeps the runner failure, so the client gets the response of the runner.
      expect(failure).toMatchObject({
        _tag: "HostOperationError",
        cause: { _tag: "RunnerOperationError" },
      });
      return hostErrorResponse(failure);
    },
  };
};

const chatRead = {
  rootPath: "",
  relativePath: "README.md",
  scope: { kind: "chat", session: chat },
};

describe("workspace file runner services", () => {
  test("relays the tree and a chat file read with the saved chat of the server", async () => {
    const files = await openWorkspaceFiles();

    expect(await files.invoke("filesystem_list_tree", { rootPath: repo })).toMatchObject({
      rootPath: repo,
      entries: [{ path: "README.md", kind: "file", gitStatus: "untracked" }],
    });
    expect(
      await files.invoke("filesystem_read_text_file", { ...chatRead, rootPath: repo }),
    ).toMatchObject({
      kind: "text",
      contents: "first\n",
    });
    expect(files.sessionReads).toEqual([chat]);
  });

  test("reads a chat file only after a server hold of the worktree gate ends", async () => {
    const files = await openWorkspaceFiles();
    await writeFile(path.join(repo, "README.md"), "first\n");
    const held = Deferred.makeUnsafe<void>();
    const hold = Effect.runFork(
      files.link.runner.invoke(
        "worktreeGate.hold",
        { paths: [repo], mode: "write" },
        { onEvent: () => Deferred.doneUnsafe(held, Exit.void) },
      ),
    );
    await run(Deferred.await(held));

    const read = files.invoke("filesystem_read_text_file", { ...chatRead, rootPath: repo });
    await run(Deferred.await(files.sessionRead));
    await Bun.sleep(20);
    await writeFile(path.join(repo, "README.md"), "after archive\n");
    await run(Fiber.interrupt(hold));

    expect(await read).toMatchObject({ kind: "text", contents: "after archive\n" });
  });
});

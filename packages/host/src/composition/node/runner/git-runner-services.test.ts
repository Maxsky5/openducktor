import { type HostCommandInputRecord, RELAYED_RUNNER_COMMANDS } from "@openducktor/contracts";
import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createRemoteFetch } from "../../../adapters/runner-link/server-side/remote-git-port";
import { HostValidationError } from "../../../effect/host-errors";
import { hostErrorResponse } from "../../../interface/router/host-invoke-failure";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import type { MachineGitPort } from "../../../ports/git-port";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { openRunnerCoreLink, type RunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

/**
 * A server router that relays the Git commands to a runner core. The runner has the checkout of
 * workspace `repo` at `/repo`. The server knows the workspaces `repo` and `known`.
 */
const openGit = async (git: Partial<MachineGitPort>) => {
  const link = await openRunnerCoreLink(
    {
      git: createGitPortTestDouble({
        canonicalizePath: (path) => Effect.succeed(path),
        readCheckout: (directory) =>
          Effect.succeed({ root: directory, commonDirectory: "/repo/.git" }),
        ...git,
      }),
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
        ]),
      }),
    },
    undefined,
    {
      "settings.repoConfigRead": ({ workspaceId }) =>
        workspaceId === "repo" || workspaceId === "known"
          ? Effect.succeed(repoConfigFixture({ workspaceId, checkouts: [] }))
          : Effect.fail(
              new HostValidationError({
                field: "workspaceId",
                message: `Workspace is not configured: ${workspaceId}`,
              }),
            ),
    },
  );
  links.push(link);
  const server = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(
      link,
      RELAYED_RUNNER_COMMANDS.filter((name) => name.startsWith("git_")),
    ),
  });
  const args = (input: HostCommandInputRecord) => ({
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    ...input,
  });
  return {
    link,
    invoke: (command: string, input: HostCommandInputRecord) =>
      Effect.runPromise(server.dispatch(command, args(input))),
    /** The error response that the client gets for a failed command. */
    failure: async (command: string, input: HostCommandInputRecord) =>
      hostErrorResponse(
        await Effect.runPromise(Effect.flip(server.dispatch(command, args(input)))),
      ),
  };
};

describe("Git runner services", () => {
  test("name a workspace that the runner has no checkout of with the server settings", async () => {
    const git = await openGit({});

    expect(await git.failure("git_get_status", { workspaceId: "unknown" })).toMatchObject({
      message: "Workspace is not configured: unknown",
    });
    expect(await git.failure("git_get_status", { workspaceId: "known" })).toMatchObject({
      message:
        "Workspace known has no checkout on the selected runner. Set up the repository under Runners before continuing.",
    });
  });

  test("share one fetch of a remote between the Git panel and merge detection", async () => {
    const fetches: string[] = [];
    const git = await openGit({
      resolveFetchRemotes: () => Effect.succeed(["origin"]),
      fetchRemote: (repoPath, remote) =>
        Effect.sync(() => {
          fetches.push(`${repoPath}:${remote}`);
          return `Fetched ${remote}`;
        }),
    });
    const mergeDetectionFetch = createRemoteFetch(git.link.runner);

    expect(
      await git.invoke("git_fetch_remote", { targetBranch: "origin/main", force: false }),
    ).toEqual({ outcome: "fetched", output: "Fetched origin" });
    expect(
      await Effect.runPromise(
        mergeDetectionFetch.fetch({ repoPath: "/repo", remote: "origin", force: false }),
      ),
    ).toEqual({ outcome: "fresh" });
    expect(fetches).toEqual(["/repo:origin"]);
  });
});

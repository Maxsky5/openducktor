import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { GitProviderService } from "../../application/git/git-provider-service";
import { GitProviderRepositoryError } from "../../ports/git-provider-errors";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createGitProviderCommandHandlers } from "./git-provider-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createGitProviderCommandHandlers", () => {
  test("routes workspace_detect_github_repository to the detection service", async () => {
    const calls: unknown[] = [];
    const service: GitProviderService = {
      detectRepository(input) {
        calls.push(input);
        return Effect.succeed({ host: "github.com", owner: "openai", name: "openducktor" });
      },
      getContext(workspace) {
        calls.push(workspace);
        return Effect.succeed(null);
      },
    };
    const router = createHostCommandRouter({
      handlers: createGitProviderCommandHandlers({
        service,
      }),
    });
    await expect(
      invokeHostCommand(router, "workspace_detect_github_repository", {
        workspaceId: "repo",
      }),
    ).resolves.toEqual({
      host: "github.com",
      owner: "openai",
      name: "openducktor",
    });
    expect(calls).toEqual([
      {
        workspaceId: "repo",
        providerId: "github",
      },
    ]);

    await expect(
      invokeHostCommand(router, "workspace_get_git_provider_context", {
        workspaceId: "repo",
      }),
    ).resolves.toBeNull();
    expect(calls.at(-1)).toEqual({ workspaceId: "repo" });
  });

  test("preserves typed provider failures", async () => {
    const failure = new GitProviderRepositoryError({
      providerId: "github",
      reason: "no_matching_remote",
      repoPath: "/repo",
      message: "No matching GitHub remote.",
      remoteNames: [],
    });
    const service: GitProviderService = {
      detectRepository: () => Effect.fail(failure),
      getContext: () => Effect.die("unexpected provider context read"),
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createGitProviderCommandHandlers({ service }),
    });

    await expect(
      Effect.runPromise(
        invokeHostCommand(router, "workspace_detect_github_repository", {
          workspaceId: "repo",
        }).pipe(Effect.flip),
      ),
    ).resolves.toBe(failure);
  });
});

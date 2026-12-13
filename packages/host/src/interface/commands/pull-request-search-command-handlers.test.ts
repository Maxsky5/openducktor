import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import type { PullRequestsSearchInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { PullRequestSearchService } from "../../application/pull-requests/pull-request-search-service";
import { createEffectHostCommandRouter } from "../router/host-command-router";
import { createPullRequestSearchCommandHandlers } from "./pull-request-search-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const routerFor = (inputs: PullRequestsSearchInput[]) => {
  const service: PullRequestSearchService = {
    search: (input) => {
      inputs.push(input);
      return Effect.succeed({ items: [], recentOnly: false });
    },
  };
  return createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createPullRequestSearchCommandHandlers(service),
  });
};

describe("createPullRequestSearchCommandHandlers", () => {
  test("passes a valid search to the service", async () => {
    const inputs: PullRequestsSearchInput[] = [];
    const input: PullRequestsSearchInput = {
      workspaceId: "repo",
      query: { kind: "recent", taskId: "task-1" },
    };

    await Effect.runPromise(
      invokeHostCommand(routerFor(inputs), "repo_pull_requests_search", input),
    );

    expect(inputs).toEqual([input]);
  });

  test.each([
    { kind: "number", number: 0 },
    { kind: "title", text: "   " },
    { kind: "recent", text: "extra" },
    { kind: "number", number: 2_147_483_648 },
    { kind: "number", number: 42, taskId: "task-1" },
  ])("rejects the invalid query %o", async (query) => {
    const inputs: PullRequestsSearchInput[] = [];

    await expect(
      Effect.runPromise(
        invokeHostCommand(routerFor(inputs), "repo_pull_requests_search", {
          workspaceId: "repo",
          query,
        }),
      ),
    ).rejects.toThrow("repo_pull_requests_search input is invalid");
    expect(inputs).toEqual([]);
  });
});

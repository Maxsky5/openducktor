import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { PullRequestReviewService } from "../../application/pull-requests/pull-request-review-service";
import { createEffectHostCommandRouter } from "../router/host-command-router";
import { createPullRequestReviewCommandHandlers } from "./pull-request-review-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

describe("createPullRequestReviewCommandHandlers", () => {
  test("preserves significant whitespace in workspace IDs", async () => {
    const receivedWorkspaceIds: string[] = [];
    const service: PullRequestReviewService = {
      getContext: (input) => {
        receivedWorkspaceIds.push(input.workspaceId);
        return Effect.succeed({
          status: "no_pull_request",
          providerId: "unknown",
          reason: "No linked pull request.",
        });
      },
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createPullRequestReviewCommandHandlers(service),
    });

    await Effect.runPromise(
      invokeHostCommand(router, "pull_request_review_context_get", {
        workspaceId: " repo ",
      }),
    );

    expect(receivedWorkspaceIds).toEqual([" repo "]);
  });

  test("rejects whitespace-only workspace IDs", async () => {
    const service: PullRequestReviewService = {
      getContext: () => Effect.die("not used"),
    };
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createPullRequestReviewCommandHandlers(service),
    });

    await expect(
      Effect.runPromise(
        invokeHostCommand(router, "pull_request_review_context_get", { workspaceId: "   " }),
      ),
    ).rejects.toThrow("workspaceId is required.");
  });
});

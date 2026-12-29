import type { PullRequestReviewService } from "../../application/pull-requests/pull-request-review-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import {
  commandInputOptionalStringSchema,
  commandInputRecordSchema,
  type HostCommandArgs,
  optionalString,
  requireRecord,
} from "./command-inputs";
import { parseRepoPathInput } from "./task-command-inputs";

const parsePullRequestReviewContextInput = (
  args: HostCommandArgs,
): Parameters<PullRequestReviewService["getContext"]>[0] => {
  const label = "pull_request_review_context_get input";
  const record = requireRecord(commandInputRecordSchema.safeParse(args), label);
  const taskId = optionalString(
    commandInputOptionalStringSchema.safeParse(record.taskId),
    "taskId",
  );
  const input: Parameters<PullRequestReviewService["getContext"]>[0] = parseRepoPathInput(
    args,
    label,
  );
  if (taskId) {
    input.taskId = taskId;
  }
  return input;
};

export const createPullRequestReviewCommandHandlers = (
  pullRequestReviewService: PullRequestReviewService,
) =>
  ({
    pull_request_review_context_get: (args) =>
      pullRequestReviewService.getContext(parsePullRequestReviewContextInput(args)),
  }) satisfies HostCommandHandlerDefinitions;

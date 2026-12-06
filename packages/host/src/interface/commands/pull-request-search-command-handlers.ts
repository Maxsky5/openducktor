import { pullRequestsSearchInputSchema } from "@openducktor/contracts";
import type { PullRequestSearchService } from "../../application/pull-requests/pull-request-search-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

export const createPullRequestSearchCommandHandlers = (service: PullRequestSearchService) =>
  ({
    repo_pull_requests_search: (args) =>
      service.search(
        parseCommandInput(pullRequestsSearchInputSchema, args, "repo_pull_requests_search"),
      ),
  }) satisfies HostCommandHandlerDefinitions;

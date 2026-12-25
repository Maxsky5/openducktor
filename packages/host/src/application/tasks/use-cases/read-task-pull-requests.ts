import { Effect } from "effect";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import { pullRequestRecordsMatch } from "../../pull-requests/pull-request-records";
import type { TaskPullRequestReads, TaskService, TaskServiceUseCaseInput } from "../task-service";
import type { createTaskPullRequestMatcher } from "./link-task-pull-requests";

/**
 * The open list has one page for each 100 open pull requests of the repository, so a sync of only a
 * few links reads each pull request alone.
 */
const OPEN_LIST_MIN_LINKS = 5;

/**
 * Reads the provider state that the pull request sync writes later in the task mutation gate. A
 * failed read keeps the reads before it.
 */
export const createTaskPullRequestReader =
  ({
    taskStore,
    matchTaskPullRequests,
  }: {
    taskStore: TaskServiceUseCaseInput["taskStore"];
    matchTaskPullRequests: ReturnType<typeof createTaskPullRequestMatcher>;
  }): TaskService["readTaskPullRequests"] =>
  (pass) => {
    const { workspaceId, repoConfig, pullRequests, providerId } = pass;
    const updates: TaskPullRequestReads["updates"] = [];
    const linkableTaskIds = new Set<string>();
    const read = Effect.gen(function* () {
      const tasks = yield* taskStore.listPullRequestSyncCandidates({ workspaceId });
      const readsOpenList = tasks.length >= OPEN_LIST_MIN_LINKS;
      for (const { id: taskId, pullRequest: linked } of tasks) {
        yield* requirePullRequestProviderMatch({
          configuredProviderId: providerId,
          linkedProviderId: linked.providerId,
        });
        const listed = readsOpenList ? yield* pass.refreshOpenLinked(linked) : null;
        const current =
          listed ?? (yield* pullRequests.refresh({ repoConfig, linkedPullRequest: linked }));
        yield* requirePullRequestProviderMatch({
          configuredProviderId: providerId,
          linkedProviderId: current.record.providerId,
        });
        if (current.record.state === "merged" || !pullRequestRecordsMatch(current.record, linked))
          updates.push({ taskId, linked, current });
      }

      const candidates = yield* taskStore.listPullRequestLinkCandidates({ workspaceId });
      yield* matchTaskPullRequests(pass, candidates, (taskId) =>
        Effect.sync(() => linkableTaskIds.add(taskId)),
      );
      // A task whose pull request closed becomes a link candidate when the sync writes that state.
      const closed = updates.filter(({ current }) => current.record.state === "closed_unmerged");
      if (closed.length === 0) return;
      yield* pass.loadOpen;
      for (const { taskId } of closed) linkableTaskIds.add(taskId);
    });
    return Effect.result(read).pipe(
      Effect.map((result) => ({
        updates,
        linkableTaskIds,
        failure: result._tag === "Failure" ? result.failure : null,
      })),
    );
  };

import { describe, expect, test } from "bun:test";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../../effect/host-errors";
import { TaskMutationProgressFailure } from "../task-mutation-progress-failure";
import {
  createTaskSyncServiceForTest,
  createEventBus,
  noMergeDetection,
  syncWorkspace,
  task,
} from "./task-sync-service.test-support";

const workspace = (repoPath: string, isActive = false): WorkspaceRecord => ({
  ...syncWorkspace(repoPath, repoPath.slice(1)),
  workspaceName: repoPath.slice(1),
  isActive,
});

describe("task mutation gate and pull request sync", () => {
  test("runs the session step after the task step with the same pass, also after a task close failure", async () => {
    const order: string[] = [];
    const blocked = new HostOperationError({ operation: "close", message: "Task not closed." });
    const sessionFailure = new HostOperationError({ operation: "sessions", message: "Offline." });
    const notified: string[] = [];
    const service = createTaskSyncServiceForTest({
      eventBus: createEventBus().eventBus,
      taskService: {
        repoPullRequestSyncDetailed: ({ pass }) =>
          Effect.sync(() => {
            order.push(`tasks:${pass.workspaceId}`);
            return {
              changedTaskIds: [],
              autoCloseFailures: [{ taskId: "task-1", failure: blocked }],
            };
          }),
      },
      syncSessionPullRequests: (pass) =>
        Effect.sync(() => order.push(`sessions:${pass.workspaceId}`)).pipe(
          Effect.andThen(Effect.fail(sessionFailure)),
        ),
      mergeDetection: {
        ...noMergeDetection,
        recordAutoCloseFailures: (_scope, failures) =>
          Effect.succeed(
            failures.map((failure) => ({ ...failure, failedAt: "2026-12-21T00:00:00Z" })),
          ),
      },
      notifyAutoCloseBlocked: (_scope, failure) => notified.push(failure.taskId),
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });

    const failure = await Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip));

    expect(order).toEqual(["tasks:repo", "sessions:repo"]);
    expect(notified).toEqual(["task-1"]);
    expect(failure).toBe(sessionFailure);
  });

  test("runs no task or session step when the provider is not configured", async () => {
    const service = createTaskSyncServiceForTest({
      eventBus: createEventBus().eventBus,
      taskService: {
        repoPullRequestSyncDetailed: () => Effect.die("unexpected task step"),
        openPullRequestPass: () =>
          Effect.succeed({ ran: false, reason: "not_configured", message: "Configure one." }),
      },
      syncSessionPullRequests: () => Effect.die("unexpected session step"),
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });

    expect(await Effect.runPromise(service.syncRepoPullRequests("repo"))).toEqual({
      ran: false,
      changedTaskIds: [],
      reason: "not_configured",
      message: "Configure one.",
    });
  });

  test("publishes changed closed cards outside Kanban retention", async () => {
    const closed = task({ status: "closed", title: "Edited closed task" });
    const { eventBus, events } = createEventBus();
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.succeed({ ran: true, changedTaskIds: [], autoCloseFailures: [] }),
        listTasks: (input) => Effect.succeed(input.doneVisibleDays === undefined ? [closed] : []),
      },
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });
    await Effect.runPromise(
      service.publishTasksUpdated(
        { workspaceId: "repo" },
        { taskIds: [closed.id], removedTaskIds: [] },
        "update-task",
        [],
      ),
    );
    expect(events[0]?.boardChanges?.cards).toEqual([closed]);
  });
  test.each(["closed", "missing", "replaced", "removing"] as const)(
    "skips a captured workspace that is %s without starting provider work",
    async (state) => {
      const { eventBus, events } = createEventBus();
      let attempts = 0;
      const captured = workspace("/repo");
      let openWorkspaces: WorkspaceRecord[] = [];
      if (state === "replaced") openWorkspaces = [{ ...captured, workspaceId: "replacement" }];
      const service = createTaskSyncServiceForTest({
        eventBus,
        taskService: {
          repoPullRequestSyncDetailed: () =>
            Effect.sync(() => {
              attempts++;
              return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
            }),
        },
        workspaceSettingsService: {
          listWorkspaces: () => Effect.succeed([workspace("/repo")]),
          getWorkspaceCatalog: () =>
            Effect.succeed({
              catalogRevision: 0,
              openWorkspaces,
              closedWorkspaces: state === "closed" ? [captured] : [],
              incompleteRemovals:
                state === "removing"
                  ? [
                      {
                        workspace: captured,
                        record: {
                          phase: "worktrees",
                          removeTaskWorktrees: true,
                        },
                      },
                    ]
                  : [],
            }),
        },
      });
      const result = await Effect.runPromise(service.syncRepoPullRequests("repo"));
      expect(result).toMatchObject({
        ran: false,
        changedTaskIds: [],
        reason: state === "closed" ? "workspace_closed" : "workspace_unavailable",
        message: expect.any(String),
      });
      expect(attempts).toBe(0);
      expect(events).toEqual([]);
    },
  );

  test("checks the chosen workspace after the prior mutation releases the gate", async () => {
    let closed = false;
    let attempts = 0;
    const service = createTaskSyncServiceForTest({
      eventBus: createEventBus().eventBus,
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.sync(() => {
            attempts++;
            return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
          }),
      },
      workspaceSettingsService: {
        listWorkspaces: () => Effect.succeed([workspace("/repo")]),
        getWorkspaceCatalog: () =>
          Effect.sync(() => ({
            catalogRevision: 0,
            openWorkspaces: closed ? [] : [workspace("/repo")],
            closedWorkspaces: closed ? [workspace("/repo")] : [],
            incompleteRemovals: [],
          })),
      },
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const mutation = yield* Effect.forkScoped(
            service.runMutation(
              "repo",
              Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(release);
                closed = true;
              }),
            ),
          );
          yield* Deferred.await(entered);
          const sync = yield* Effect.forkScoped(service.syncRepoPullRequests("repo"));
          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(mutation);
          expect(yield* Fiber.join(sync)).toMatchObject({ ran: false, reason: "workspace_closed" });
        }),
      ),
    );
    expect(attempts).toBe(0);
  });

  test("propagates catalog read failures and permits a later manual sync", async () => {
    const failure = new HostOperationError({
      operation: "test.catalog",
      message: "Cannot read workspace settings.",
    });
    let fail = true;
    let attempts = 0;
    const service = createTaskSyncServiceForTest({
      eventBus: createEventBus().eventBus,
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.sync(() => {
            attempts++;
            return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
          }),
      },
      workspaceSettingsService: {
        listWorkspaces: () => Effect.succeed([workspace("/repo")]),
        getWorkspaceCatalog: () =>
          fail
            ? Effect.fail(failure)
            : Effect.succeed({
                catalogRevision: 0,
                openWorkspaces: [workspace("/repo")],
                closedWorkspaces: [],
                incompleteRemovals: [],
              }),
      },
    });
    expect(await Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip))).toBe(
      failure,
    );
    expect(attempts).toBe(0);
    fail = false;
    expect(await Effect.runPromise(service.syncRepoPullRequests("repo"))).toEqual({
      ran: true,
      changedTaskIds: [],
      autoCloseFailures: [],
    });
    expect(attempts).toBe(1);
  });

  test.each(["failure", "interruption"] as const)(
    "releases the repository mutation gate after %s",
    async (outcome) => {
      const sync = createTaskSyncServiceForTest({
        eventBus: createEventBus().eventBus,
        taskService: {
          repoPullRequestSyncDetailed: () => Effect.die("Unexpected task pull request sync"),
          openPullRequestPass: () =>
            Effect.succeed({
              ran: false,
              reason: "not_configured",
              message: "Configure a Git provider.",
            }),
        },
        workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
      });
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const first = yield* Effect.forkScoped(
              sync.runMutation(
                "repo",
                Effect.gen(function* () {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                  return yield* Effect.fail("Mutation failed");
                }),
              ),
            );
            yield* Deferred.await(entered);
            const queued = yield* Effect.forkScoped(
              sync.runMutation("repo", Effect.succeed("next")),
            );
            expect(yield* sync.runMutation("other-repo", Effect.succeed("independent"))).toBe(
              "independent",
            );
            if (outcome === "interruption") {
              yield* Fiber.interrupt(first);
            } else {
              yield* Deferred.succeed(release, undefined);
              expect(yield* Fiber.join(first).pipe(Effect.flip)).toBe("Mutation failed");
            }
            expect(yield* Fiber.join(queued)).toBe("next");
          }),
        ),
      );
    },
  );

  test("does not construct an event for a legitimate no-op pull request sync", async () => {
    const { eventBus, events } = createEventBus();
    const reports: unknown[] = [];
    const service = createTaskSyncServiceForTest({
      eventBus,
      publicationReporter: {
        report: (failure) =>
          Effect.sync(() => {
            reports.push(failure);
          }),
      },
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.succeed({ ran: true, changedTaskIds: [], autoCloseFailures: [] }),
      },
      workspaceSettingsService: {
        listWorkspaces: () => Effect.succeed([workspace("/repo")]),
      },
    });

    await expect(Effect.runPromise(service.syncRepoPullRequests("repo"))).resolves.toEqual({
      ran: true,
      changedTaskIds: [],
      autoCloseFailures: [],
    });

    expect(events).toEqual([]);
    expect(reports).toEqual([]);
  });

  test("keeps the merged tasks that a sync cannot close, and notifies each one once", async () => {
    const { eventBus, events } = createEventBus();
    const blocked = new HostOperationError({
      operation: "close",
      message: "Saved chats work in a removed worktree.",
    });
    const recorded: unknown[] = [];
    const notified: unknown[] = [];
    let known = false;
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.succeed({
            ran: true,
            changedTaskIds: ["task-1"],
            autoCloseFailures: [{ taskId: "task-1", failure: blocked }],
          }),
      },
      mergeDetection: {
        ...noMergeDetection,
        recordAutoCloseFailures: (scope, failures) =>
          Effect.sync(() => {
            recorded.push({ scope, failures });
            const failure = { ...failures[0]!, failedAt: "2026-11-03T10:00:00.000Z" };
            // Only the first failure of a task is new.
            const fresh = known ? [] : [failure];
            known = true;
            return fresh;
          }),
      },
      notifyAutoCloseBlocked: (scope, failure) => notified.push({ scope, failure }),
      workspaceSettingsService: {
        listWorkspaces: () => Effect.succeed([workspace("/repo")]),
      },
    });

    for (let run = 0; run < 2; run += 1) {
      // The sync still fails, so a manual sync shows why.
      expect(await Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip))).toBe(
        blocked,
      );
    }

    // The merged pull request is saved, so each sync publishes the task.
    expect(events).toHaveLength(2);
    expect(recorded).toEqual([
      {
        scope: { workspaceId: "repo" },
        failures: [{ taskId: "task-1", message: "Saved chats work in a removed worktree." }],
      },
      {
        scope: { workspaceId: "repo" },
        failures: [{ taskId: "task-1", message: "Saved chats work in a removed worktree." }],
      },
    ]);
    expect(notified).toEqual([
      {
        scope: { workspaceId: "repo" },
        failure: {
          taskId: "task-1",
          message: "Saved chats work in a removed worktree.",
          failedAt: "2026-11-03T10:00:00.000Z",
        },
      },
    ]);
  });

  test.each([true, false])(
    "syncs all open workspaces with an active workspace set to %s",
    async (hasActiveWorkspace) => {
      const { eventBus, events } = createEventBus();
      const calls: unknown[] = [];
      const service = createTaskSyncServiceForTest({
        eventBus,
        taskService: {
          repoPullRequestSyncDetailed(input) {
            return Effect.sync(() => {
              calls.push({ workspaceId: input.workspaceId });
              return { ran: true, changedTaskIds: ["task-1", "task-2"], autoCloseFailures: [] };
            });
          },
        },
        workspaceSettingsService: {
          listWorkspaces() {
            return Effect.succeed([
              workspace("/first"),
              workspace("/repo", hasActiveWorkspace),
              workspace("/last"),
            ]);
          },
        },
      });
      await Effect.runPromise(service.syncOpenWorkspaces());
      expect(calls).toEqual(["first", "repo", "last"].map((workspaceId) => ({ workspaceId })));
      expect(events).toMatchObject(
        ["first", "repo", "last"].map((workspaceId) => ({
          kind: "tasks_updated",
          workspaceId,
          taskIds: ["task-1", "task-2"],
        })),
      );
    },
  );

  test("runs a merge detection pass after each workspace pull request sync", async () => {
    const { eventBus } = createEventBus();
    const steps: string[] = [];
    const logs: string[] = [];
    const service = createTaskSyncServiceForTest({
      eventBus,
      logger: { error: (message) => Effect.sync(() => logs.push(message)) },
      taskService: {
        repoPullRequestSyncDetailed: ({ workspaceId }) =>
          Effect.sync(() => {
            steps.push(`sync:${workspaceId}`);
            return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
          }),
      },
      mergeDetection: {
        ...noMergeDetection,
        runPass: ({ workspaceId }) =>
          Effect.suspend(() => {
            steps.push(`detect:${workspaceId}`);
            return workspaceId === "first"
              ? Effect.fail(new HostOperationError({ operation: "test", message: "Git failed." }))
              : Effect.succeed({ workspaceId, tasks: [], autoCloseFailures: [] });
          }),
      },
      workspaceSettingsService: {
        listWorkspaces: () => Effect.succeed([workspace("/first"), workspace("/last")]),
      },
    });

    await Effect.runPromise(service.syncOpenWorkspaces());

    expect(steps).toEqual(["sync:first", "detect:first", "sync:last", "detect:last"]);
    expect(logs).toEqual([
      "Merge detection iteration failed; the scheduler will retry on the next interval: workspace first: Git failed.",
    ]);
  });

  test("skips a workspace that closed or went away after the loop listed it", async () => {
    const { eventBus } = createEventBus();
    const steps: string[] = [];
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        repoPullRequestSyncDetailed: ({ workspaceId }) =>
          Effect.sync(() => {
            steps.push(`sync:${workspaceId}`);
            return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
          }),
      },
      mergeDetection: {
        ...noMergeDetection,
        runPass: ({ workspaceId }) =>
          Effect.sync(() => {
            steps.push(`detect:${workspaceId}`);
            return { workspaceId, tasks: [], autoCloseFailures: [] };
          }),
      },
      workspaceSettingsService: {
        listWorkspaces: () =>
          Effect.succeed([workspace("/open"), workspace("/closed"), workspace("/removed")]),
        getWorkspaceCatalog: () =>
          Effect.succeed({
            catalogRevision: 0,
            openWorkspaces: [workspace("/open")],
            closedWorkspaces: [workspace("/closed")],
            incompleteRemovals: [],
          }),
      },
    });

    await Effect.runPromise(service.syncOpenWorkspaces());

    expect(steps).toEqual(["sync:open", "detect:open"]);
  });

  test("publishes partial sync progress once and returns the original failure", async () => {
    const { eventBus, events } = createEventBus();
    const mutationFailure = new HostOperationError({
      operation: "task.repo-pull-request-sync",
      message: "second task failed",
    });
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        repoPullRequestSyncDetailed() {
          return Effect.fail(
            new TaskMutationProgressFailure({
              operation: "repo-pull-request-sync",
              changes: { taskIds: ["task-1", "task-2"], removedTaskIds: [] },
              failure: mutationFailure,
            }),
          );
        },
      },
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });

    await expect(
      Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip)),
    ).resolves.toBe(mutationFailure);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "tasks_updated",
      workspaceId: "repo",
      taskIds: ["task-1", "task-2"],
    });
  });

  test("retains partial pull request sync failure when its snapshot read fails", async () => {
    const mutationFailure = new HostOperationError({
      operation: "task.repo-pull-request-sync",
      message: "Second task failed",
    });
    const snapshotFailure = new HostOperationError({
      operation: "task.list",
      message: "Snapshot unavailable",
    });
    const { eventBus, events } = createEventBus();
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        listTasks: () => Effect.fail(snapshotFailure),
        repoPullRequestSyncDetailed: () =>
          Effect.fail(
            new TaskMutationProgressFailure({
              operation: "repo-pull-request-sync",
              changes: { taskIds: ["task-1"], removedTaskIds: [] },
              failure: mutationFailure,
            }),
          ),
      },
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });
    const failure = await Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip));
    expect(failure.message).toContain(mutationFailure.message);
    expect(failure.message).toContain("Task changes were saved");
    expect(failure).toMatchObject({ cause: { mutationFailure, snapshotFailure } });
    expect(events).toEqual([]);
  });

  test("combines partial sync and publication failures", async () => {
    const mutationFailure = new HostOperationError({
      operation: "task.repo-pull-request-sync",
      message: "second task failed",
    });
    const publicationCause = new Error("event bus failed");
    const service = createTaskSyncServiceForTest({
      eventBus: {
        publish() {
          throw publicationCause;
        },
      },
      taskService: {
        repoPullRequestSyncDetailed: () =>
          Effect.fail(
            new TaskMutationProgressFailure({
              operation: "repo-pull-request-sync",
              changes: { taskIds: ["task-1"], removedTaskIds: [] },
              failure: mutationFailure,
            }),
          ),
      },
      workspaceSettingsService: { listWorkspaces: () => Effect.succeed([workspace("/repo")]) },
    });

    await expect(
      Effect.runPromise(service.syncRepoPullRequests("repo").pipe(Effect.flip)),
    ).resolves.toMatchObject({
      _tag: "HostOperationError",
      message: expect.stringContaining("second task failed"),
      cause: { mutationFailure, publicationFailure: publicationCause },
      details: { durableState: "committed", stage: "acceptance" },
    });
  });

  test("logs each failed workspace and continues after partial sync progress", async () => {
    const { eventBus, events } = createEventBus();
    const mutationFailure = new HostOperationError({
      operation: "task.repo-pull-request-sync",
      message: "second task failed",
    });
    const { logs, calls } = await Effect.runPromise(
      Effect.gen(function* () {
        const logs: string[] = [];
        const calls: string[] = [];
        const service = createTaskSyncServiceForTest({
          eventBus,
          logger: {
            error: (message) =>
              Effect.sync(() => {
                logs.push(message);
              }),
          },
          taskService: {
            repoPullRequestSyncDetailed: ({ workspaceId }) =>
              Effect.gen(function* () {
                calls.push(workspaceId);
                if (workspaceId === "partial") {
                  return yield* new TaskMutationProgressFailure({
                    operation: "repo-pull-request-sync",
                    changes: { taskIds: ["task-1"], removedTaskIds: [] },
                    failure: mutationFailure,
                  });
                }
                if (workspaceId === "failed") {
                  return yield* new HostOperationError({
                    operation: "task.repo-pull-request-sync",
                    message: "provider unavailable",
                  });
                }
                return { ran: true, changedTaskIds: ["task-2"], autoCloseFailures: [] };
              }),
          },
          workspaceSettingsService: {
            listWorkspaces: () =>
              Effect.succeed([
                workspace("/partial"),
                workspace("/failed", true),
                workspace("/healthy"),
              ]),
          },
        });
        const loop = yield* service.startTaskSyncLoop();
        yield* TestClock.adjust(0);
        yield* loop.stop();
        return { logs, calls };
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(calls).toEqual(["partial", "failed", "healthy"]);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toContain("workspace partial");
    expect(logs[0]).toContain("second task failed");
    expect(logs[1]).toContain("workspace failed");
    expect(logs[1]).toContain("provider unavailable");
    expect(
      logs.every((message) => message.includes("the scheduler will retry on the next interval")),
    ).toBe(true);
    expect(events).toMatchObject([
      { workspaceId: "partial", taskIds: ["task-1"] },
      { workspaceId: "healthy", taskIds: ["task-2"] },
    ]);
  });

  test("syncs at startup, refreshes open workspaces each interval, and stops scheduling", async () => {
    const { eventBus } = createEventBus();
    const calls: unknown[] = [];
    let openWorkspaces = [workspace("/repo", true), workspace("/other")];
    const service = createTaskSyncServiceForTest({
      eventBus,
      taskService: {
        repoPullRequestSyncDetailed(input) {
          return Effect.sync(() => {
            calls.push({ workspaceId: input.workspaceId });
            return { ran: true, changedTaskIds: [], autoCloseFailures: [] };
          });
        },
      },
      workspaceSettingsService: {
        listWorkspaces() {
          return Effect.sync(() => openWorkspaces);
        },
      },
    });
    const snapshots = await Effect.runPromise(
      Effect.gen(function* () {
        const loop = yield* service.startTaskSyncLoop();
        try {
          yield* TestClock.adjust(0);
          const startup = [...calls];
          openWorkspaces = [workspace("/other")];
          yield* TestClock.adjust(5 * 60 * 1000 - 1);
          const beforeInterval = [...calls];
          yield* TestClock.adjust(1);
          const nextInterval = [...calls];
          yield* loop.stop();
          yield* TestClock.adjust(5 * 60 * 1000);
          return { startup, beforeInterval, nextInterval, afterStop: [...calls] };
        } finally {
          yield* loop.stop();
        }
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(snapshots).toEqual({
      startup: [{ workspaceId: "repo" }, { workspaceId: "other" }],
      beforeInterval: [{ workspaceId: "repo" }, { workspaceId: "other" }],
      nextInterval: [{ workspaceId: "repo" }, { workspaceId: "other" }, { workspaceId: "other" }],
      afterStop: [{ workspaceId: "repo" }, { workspaceId: "other" }, { workspaceId: "other" }],
    });
  });

  test.each(["workspace lookup", "workspace sync"])(
    "reports lifecycle logging failures during %s to the live owner before shutdown",
    async (failureStage) => {
      const { eventBus } = createEventBus();
      const persistenceError = new HostOperationError({
        operation: "host.lifecycle.log-error",
        message: "persistent task-sync log failed",
      });
      const calls: string[] = [];
      const logs: string[] = [];
      const { reportedFailure, stopResult } = await Effect.runPromise(
        Effect.gen(function* () {
          const failureReported = yield* Deferred.make<HostOperationError>();
          const service = createTaskSyncServiceForTest({
            eventBus,
            intervalMs: 0,
            logger: {
              error: (message) =>
                Effect.gen(function* () {
                  logs.push(message);
                  return yield* persistenceError;
                }),
            },
            onBackgroundFailure: (failure) =>
              Deferred.succeed(failureReported, failure).pipe(Effect.asVoid),
            taskService: {
              repoPullRequestSyncDetailed({ workspaceId }) {
                return Effect.gen(function* () {
                  calls.push(workspaceId);
                  return yield* new HostOperationError({
                    operation: "test.task-sync.provider",
                    message: "provider unavailable",
                  });
                });
              },
            },
            workspaceSettingsService: {
              listWorkspaces() {
                if (failureStage === "workspace sync") {
                  return Effect.succeed([workspace("/repo"), workspace("/other")]);
                }
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.task-sync.list-workspaces",
                    message: "workspace read failed",
                  }),
                );
              },
            },
          });

          const loop = yield* service.startTaskSyncLoop();
          const reportedFailure = yield* Deferred.await(failureReported);
          const stopResult = yield* Effect.result(loop.stop());
          return { reportedFailure, stopResult };
        }),
      );

      expect(reportedFailure).toMatchObject({
        _tag: "HostOperationError",
        operation: "task-sync.log-iteration-failure",
        cause: persistenceError,
      });
      expect(logs).toHaveLength(1);
      expect(calls).toEqual(failureStage === "workspace sync" ? ["repo"] : []);
      expect(stopResult._tag).toBe("Failure");
      if (stopResult._tag === "Success") {
        throw new Error("expected task-sync loop logging failure");
      }
      expect(stopResult.failure).toMatchObject({
        _tag: "HostOperationError",
        operation: "task-sync.log-iteration-failure",
        cause: persistenceError,
      });
    },
  );

  test("waits for an admitted lifecycle log append before shutdown completes", async () => {
    const { eventBus } = createEventBus();
    const { stopBeforeRelease, stopResult } = await Effect.runPromise(
      Effect.gen(function* () {
        const logStarted = yield* Deferred.make<void>();
        const releaseLog = yield* Deferred.make<void>();
        const stopStarted = yield* Deferred.make<void>();
        const service = createTaskSyncServiceForTest({
          eventBus,
          intervalMs: 0,
          logger: {
            error: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(logStarted, undefined);
                yield* Deferred.await(releaseLog);
              }),
          },
          onBackgroundFailure: () => Effect.void,
          taskService: {
            repoPullRequestSyncDetailed() {
              return Effect.succeed({ ran: true, changedTaskIds: [], autoCloseFailures: [] });
            },
          },
          workspaceSettingsService: {
            listWorkspaces() {
              return Effect.fail(
                new HostOperationError({
                  operation: "test.task-sync.list-workspaces",
                  message: "workspace read failed",
                }),
              );
            },
          },
        });

        const loop = yield* service.startTaskSyncLoop();
        yield* Deferred.await(logStarted);
        const stopFiber = yield* Effect.forkChild(
          Effect.gen(function* () {
            yield* Deferred.succeed(stopStarted, undefined);
            return yield* Effect.result(loop.stop());
          }),
        );
        yield* Deferred.await(stopStarted);
        yield* Effect.yieldNow;
        const stopBeforeRelease = stopFiber.pollUnsafe();
        yield* Deferred.succeed(releaseLog, undefined);
        const stopResult = yield* Fiber.join(stopFiber);
        return { stopBeforeRelease, stopResult };
      }),
    );

    expect(stopBeforeRelease).toBeUndefined();
    expect(stopResult._tag).toBe("Success");
  });

  test("does not lose an admitted lifecycle logging failure racing shutdown", async () => {
    const { eventBus } = createEventBus();
    const persistenceError = new HostOperationError({
      operation: "host.lifecycle.log-error",
      message: "persistent task-sync log failed during shutdown",
    });
    const reportedFailures: HostOperationError[] = [];
    const { stopBeforeRelease, stopResult } = await Effect.runPromise(
      Effect.gen(function* () {
        const logStarted = yield* Deferred.make<void>();
        const releaseLog = yield* Deferred.make<void>();
        const stopStarted = yield* Deferred.make<void>();
        const service = createTaskSyncServiceForTest({
          eventBus,
          intervalMs: 0,
          logger: {
            error: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(logStarted, undefined);
                yield* Deferred.await(releaseLog);
                return yield* Effect.fail(persistenceError);
              }),
          },
          onBackgroundFailure: (failure) =>
            Effect.sync(() => {
              reportedFailures.push(failure);
            }),
          taskService: {
            repoPullRequestSyncDetailed() {
              return Effect.succeed({ ran: true, changedTaskIds: [], autoCloseFailures: [] });
            },
          },
          workspaceSettingsService: {
            listWorkspaces() {
              return Effect.fail(
                new HostOperationError({
                  operation: "test.task-sync.list-workspaces",
                  message: "workspace read failed",
                }),
              );
            },
          },
        });

        const loop = yield* service.startTaskSyncLoop();
        yield* Deferred.await(logStarted);
        const stopFiber = yield* Effect.forkChild(
          Effect.gen(function* () {
            yield* Deferred.succeed(stopStarted, undefined);
            return yield* Effect.result(loop.stop());
          }),
        );
        yield* Deferred.await(stopStarted);
        yield* Effect.yieldNow;
        const stopBeforeRelease = stopFiber.pollUnsafe();
        yield* Deferred.succeed(releaseLog, undefined);
        const stopResult = yield* Fiber.join(stopFiber);
        return { stopBeforeRelease, stopResult };
      }),
    );

    expect(stopBeforeRelease).toBeUndefined();
    expect(stopResult._tag).toBe("Failure");
    expect(reportedFailures).toEqual([
      expect.objectContaining({
        _tag: "HostOperationError",
        operation: "task-sync.log-iteration-failure",
        cause: persistenceError,
      }),
    ]);
  });

  test("stops without waiting for an in-flight pull request sync iteration", async () => {
    const { eventBus, events } = createEventBus();
    const calls: string[] = [];
    const eventsBeforeAndAfterRelease = await Effect.runPromise(
      Effect.gen(function* () {
        const syncStarted = yield* Deferred.make<void>();
        const releaseSync = yield* Deferred.make<void>();
        const syncFinished = yield* Deferred.make<void>();
        const service = createTaskSyncServiceForTest({
          eventBus,
          intervalMs: 1,
          taskService: {
            repoPullRequestSyncDetailed({ workspaceId }) {
              return Effect.uninterruptible(
                Effect.gen(function* () {
                  calls.push(workspaceId);
                  yield* Deferred.succeed(syncStarted, undefined);
                  yield* Deferred.await(releaseSync);
                  yield* Deferred.succeed(syncFinished, undefined);
                  return { ran: true, changedTaskIds: ["task-1"], autoCloseFailures: [] };
                }),
              );
            },
          },
          workspaceSettingsService: {
            listWorkspaces() {
              return Effect.succeed([workspace("/repo", true), workspace("/other")]);
            },
          },
        });

        const loop = yield* service.startTaskSyncLoop();
        yield* TestClock.adjust(1);
        yield* Deferred.await(syncStarted);
        yield* loop.stop();
        const beforeRelease = [...events];
        yield* Deferred.succeed(releaseSync, undefined);
        yield* Deferred.await(syncFinished);
        yield* Effect.yieldNow;
        return { beforeRelease, afterRelease: [...events] };
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(eventsBeforeAndAfterRelease).toEqual({ beforeRelease: [], afterRelease: [] });
    // Workspaces sync in parallel, so both syncs were in flight at the stop.
    expect(calls).toEqual(["repo", "other"]);
  });
});

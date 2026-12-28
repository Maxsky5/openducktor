import { createSqliteAgentSessionTurnStore } from "./sqlite-agent-session-turn-store";
import { createOperationGuard } from "../../infrastructure/local-ipc/operation-guard";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";
import { expect, test } from "bun:test";
import type { AgentMessageSubmitInput, AgentSessionControlSendInput } from "@openducktor/contracts";
import { Deferred, Effect, Fiber, Result } from "effect";
import path from "node:path";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createAgentMessageDeliveryService } from "../../application/agent-sessions/agent-message-delivery-service";
import type { QueuedSubmissionCommit } from "../../application/agent-sessions/agent-message-queue-admission";
import {
  ref as sampleRef,
  sessionState,
  editIdOf,
} from "../../application/agent-sessions/test-support/agent-message-delivery-harness";
import { createQueueAttachments } from "../attachments/queue-attachment-adapter";
import { BUILTIN_TASK_ASSIGNMENT } from "../../application/tasks/task-workflows";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import { AgentSessionBusyError } from "../../ports/agent-session-send-error";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { createLocalAttachmentAdapter } from "../attachments/local-attachment-adapter";
import { createSqliteTaskRepository } from "./sqlite-task-repository";
import { createSqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import {
  createSqliteTaskStoreHarness,
  openHostDatabaseTestConnection,
  insertRawTask,
} from "./sqlite-task-store-test-support";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import { createSqliteSessionMessageQueueStore } from "./sqlite-session-message-queue-store";

const run = Effect.runPromise;
const time = "2026-10-08T10:00:00.000Z";

test.each([false, true])(
  "recovers pending and interrupted delivery and keeps accepted entries cleared (feedback: %s)",
  async (feedback) => {
    const fixture = await createSqliteTaskStoreHarness();
    const managers: ReturnType<typeof createSqliteHostDatabaseManager>[] = [];
    const backgroundFailures: HostError[] = [];
    try {
      const { scope } = fixture;
      const task = await run(
        fixture.store.createTask({
          ...scope,
          status: "human_review",
          workflow: BUILTIN_TASK_ASSIGNMENT,
          task: { title: "Test restart", issueType: "feature", priority: 2 },
        }),
      );
      const saved = createAgentSessionRecord({
        runtimeKind: sampleRef.runtimeKind,
        role: "build",
        externalSessionId: sampleRef.externalSessionId,
        workingDirectory: sampleRef.workingDirectory,
      });
      const owner = { ...scope, taskId: task.id };
      const ref = { ...sampleRef, workspaceId: scope.workspaceId };
      const ownershipScope = { catalogRevision: 0, workspaces: [scope] };
      if (feedback) {
        await run(fixture.store.upsertAgentSession({ ...owner, session: saved, ownershipScope }));
      } else {
        const workspaceSessions = createSqliteWorkspaceSessionStore(fixture);
        await run(
          workspaceSessions.create({
            ...scope,
            ownershipScope,
            session: {
              id: "saved-chat",
              runnerId: ref.runnerId,
              runtimeKind: ref.runtimeKind,
              externalSessionId: ref.externalSessionId,
              executionTarget: {
                kind: "local_worktree",
                workingDirectory: ref.workingDirectory,
                branchName: "feat/saved-chat",
                worktreeState: "present",
              },
              roleSnapshot: null,
              selectedModel: null,
              generatedTitle: null,
              manualTitle: null,
              targetBranch: null,
              createdAt: 1,
              updatedAt: 1,
              archivedAt: null,
            },
          }),
        );
      }

      const input: AgentMessageSubmitInput = {
        ...ref,
        mode: "default",
        sessionScope: feedback
          ? { workspaceId: scope.workspaceId, taskId: task.id, kind: "workflow", role: saved.role }
          : { workspaceId: scope.workspaceId, kind: "repository" },
        submissionId: "submission-restart",
        parts: [{ kind: "text", text: "Keep my feedback" }],
      };
      const stage = path.join(fixture.configDir, "stage");
      await mkdir(stage);
      const file = path.join(stage, "attachment.txt");
      await writeFile(file, "attachment bytes");
      input.parts.push({
        kind: "attachment",
        attachment: { id: "local-file", name: "attachment.txt", path: file, kind: "pdf" },
      });

      const local = {
        ...createLocalAttachmentAdapter(fixture.configDir),
        stageDirectory: () => stage,
      };
      const sent: AgentSessionControlSendInput[] = [];
      let native: "busy" | "running" | "accepted" = "busy";
      let beforeMaterialize = Effect.void;
      let beforeCommit: Effect.Effect<void, HostError> = Effect.void;
      const dispatch = Effect.runSync(Deferred.make<void>());
      const open = async () => {
        const manager = createSqliteHostDatabaseManager({
          configDir: fixture.configDir,
          taskWorkflows: builtinTaskWorkflows,
          openConnection: openHostDatabaseTestConnection,
        });
        managers.push(manager);
        const tasks = createSqliteTaskRepository({ contextProvider: manager.withDatabase });
        const background: Effect.Effect<void, HostError>[] = [];
        const files = createQueueAttachments(
          local,
          path.join(fixture.configDir, "message-queue-attachments"),
        );
        const store = createSqliteSessionMessageQueueStore(manager);
        const service = createAgentMessageDeliveryService({
          persistence: {
            checkRelease: () => Effect.succeed({ kind: "explicit" }),
            tryGuard: createOperationGuard(fixture.configDir),
            onRunner: (_id, work) => work,
            store,
            attachments: {
              ...files,
              keep: (entry, parts) => files.keep(entry, parts).pipe(Effect.tap(() => beforeCommit)),
              materialize: (parts) =>
                beforeMaterialize.pipe(Effect.andThen(files.materialize(parts))),
            },
            ownsQueue: () => Effect.succeed(true),
            onBackgroundFailure: (failure) => backgroundFailures.push(failure),
          },
          prepare: Effect.succeed,
          runOperation: (_target, work) => work,
          prepareQueueResume: () => Effect.void,
          commitQueueResume: (commit) => Effect.sync(commit),
          now: () => time,
          submissionFingerprint: (entry) => JSON.stringify(entry.parts),
          steeringAvailability: () => Effect.succeed({ available: true }),
          publish: () => {},
          runInBackground: (effect) => background.push(effect),
          send: (message) =>
            Effect.gen(function* () {
              if (native === "busy")
                return yield* new AgentSessionBusyError({
                  message: "Runtime busy",
                  cause: undefined,
                });
              sent.push(message);
              if (native === "running") {
                yield* Deferred.succeed(dispatch, undefined);
                return yield* Effect.never;
              }
              return {
                type: "user_message" as const,
                externalSessionId: ref.externalSessionId,
                timestamp: time,
                state: "read" as const,
                messageId: "accepted",
                message: "Keep my feedback",
                parts: [],
              };
            }),
        });
        await run(service.initialize());
        return {
          service,
          tasks,
          background,
          stop: () => run(manager.dispose()),
          attach: async () => {
            await run(
              service.observeChanges([
                {
                  type: "session_upsert",
                  session: { ...sessionState({ activity: "idle" }), ref },
                },
              ]),
            );
            service.observeAttached(ref);
          },
          entries: () => service.listQueues(ref).flatMap((queue) => queue.entries),
        };
      };
      const first = await open();
      const commitFeedback = (tasks: typeof first.tasks): QueuedSubmissionCommit | undefined =>
        feedback
          ? (enqueueMessage, onCommitted) =>
              tasks
                .transitionTask({
                  ...owner,
                  enqueueMessage,
                  decide: () =>
                    Result.succeed({ status: "in_progress", workflowId: task.workflowId }),
                })
                .pipe(
                  Effect.mapError((cause) => toHostOperationError(cause, "test.feedback")),
                  Effect.tap(() => Effect.sync(onCommitted)),
                )
          : undefined;
      if (feedback) {
        const badCommit: QueuedSubmissionCommit = (enqueueMessage) =>
          first.tasks
            .transitionTask({
              ...owner,
              enqueueMessage,
              decide: () => Result.succeed({ status: "", workflowId: task.workflowId }),
            })
            .pipe(Effect.mapError((cause) => toHostOperationError(cause, "test.feedback")));
        await expect(
          run(
            first.service.submit({ ...input, submissionId: "rolled-back" }, undefined, badCommit),
          ),
        ).rejects.toThrow("chk_tasks_status");
        const afterRollback = await open();
        expect((await run(afterRollback.tasks.getTask(owner))).status).toBe("human_review");
        expect(afterRollback.entries()).toEqual([]);
        await afterRollback.stop();
      }
      // A sibling can inspect the directory between the copy and the transaction.
      const sibling = await open();
      beforeCommit = sibling.service.verifyRunner(ref.runnerId);
      expect(
        (await run(first.service.submit(input, undefined, commitFeedback(first.tasks)))).kind,
      ).toBe("queued");
      beforeCommit = Effect.void;
      await run(sibling.service.verifyRunner(ref.runnerId));
      await sibling.stop();
      expect((await run(first.tasks.getTask(owner))).status).toBe(
        feedback ? "in_progress" : "human_review",
      );
      const beginEdit = { kind: "begin_edit" as const, submissionId: input.submissionId };
      const previousEdit = feedback
        ? undefined
        : editIdOf(
            (await run(first.service.manage({ ...input, action: beginEdit }))).queue.entries[0],
          );
      await first.stop();
      await rm(file);

      const waiting = await open();
      expect(waiting.entries()).toMatchObject([
        { state: "queued", submissionId: input.submissionId },
      ]);
      expect(waiting.background).toHaveLength(0);
      const replay = { ...input, parts: input.parts.filter((part) => part.kind === "text") };
      await expect(run(waiting.service.submit(replay))).rejects.toThrow("saved message queue");
      expect(waiting.entries()).toHaveLength(1);
      if (previousEdit) {
        const { queue } = await run(waiting.service.manage({ ...input, action: beginEdit }));
        const editId = editIdOf(queue.entries[0]);
        expect(editId).not.toBe(previousEdit);
        expect(queue.entries[0]?.parts[0]).toEqual(input.parts[0]);
        await run(
          waiting.service.manage({
            ...input,
            action: { kind: "cancel_edit", submissionId: input.submissionId, editId },
          }),
        );
      }
      await waiting.attach();
      if (!feedback) {
        const entered = Deferred.makeUnsafe<void>();
        const finish = Deferred.makeUnsafe<void>();
        beforeMaterialize = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
        );
        const preparing = waiting.background.shift();
        if (!preparing) throw new Error("Opening the saved chat did not schedule delivery.");
        native = "accepted";
        await run(
          Effect.gen(function* () {
            const delivery = yield* Effect.forkChild(preparing);
            yield* Deferred.await(entered);
            const stopping = yield* Effect.forkChild(waiting.service.pauseForStop(ref), {
              startImmediately: true,
            });
            yield* Deferred.succeed(finish, undefined);
            yield* Fiber.join(delivery);
            yield* Fiber.join(stopping);
          }),
        );
        expect(sent).toHaveLength(0);
        expect(waiting.entries()).toMatchObject([{ state: "queued" }]);
        beforeMaterialize = Effect.void;
        await run(waiting.service.manage({ ...input, action: { kind: "resume" } }));
      }
      native = "running";
      const send = waiting.background.shift();
      if (!send) throw new Error("Opening the saved chat did not schedule delivery.");
      const sending = Effect.runFork(send);
      await run(Deferred.await(dispatch));
      expect(waiting.entries()[0]?.state).toBe("sending");
      expect(await readFile(file, "utf8")).toBe("attachment bytes");
      // A host that starts during the send cannot tell the result, so it never sends it again.
      const concurrent = await open();
      expect(concurrent.entries()).toMatchObject([{ state: "acceptance_unknown" }]);
      await concurrent.stop();
      await run(Fiber.interrupt(sending));
      await waiting.stop();

      const uncertain = await open();
      expect(uncertain.entries()).toMatchObject([{ state: "acceptance_unknown" }]);
      await expect(run(uncertain.service.submit(replay))).rejects.toThrow("saved message queue");
      await uncertain.attach();
      for (const work of uncertain.background.splice(0)) await run(work);
      expect(sent).toHaveLength(1);
      await run(
        uncertain.service.manage({
          ...input,
          action: { kind: "dismiss", submissionId: input.submissionId },
        }),
      );
      expect(uncertain.entries()).toEqual([]);
      expect(uncertain.background).toHaveLength(0);

      native = "busy";
      if (feedback) {
        await run(
          uncertain.tasks.transitionTask({
            ...owner,
            decide: () => Result.succeed({ status: "human_review", workflowId: task.workflowId }),
          }),
        );
      }
      await run(
        uncertain.service.submit(
          { ...input, submissionId: "next-submission" },
          undefined,
          commitFeedback(uncertain.tasks),
        ),
      );
      await uncertain.stop();
      const accepted = await open();
      const attachment = accepted.entries()[0]?.parts.find((part) => part.kind === "attachment");
      if (!attachment) throw new Error("The recovered message is missing its attachment.");
      const durableFile = attachment.attachment.path;
      expect(await readFile(durableFile, "utf8")).toBe("attachment bytes");
      native = "accepted";
      await accepted.attach();
      for (const work of accepted.background.splice(0)) await run(work);
      expect(sent).toHaveLength(2);
      expect(accepted.entries()).toEqual([]);
      await expect(readFile(durableFile)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(file, "utf8")).toBe("attachment bytes");
      await accepted.stop();

      const last = await open();
      expect(last.entries()).toEqual([]);
      expect(backgroundFailures).toEqual([]);
    } finally {
      for (const manager of managers) await run(manager.dispose());
      await fixture.cleanup();
    }
  },
);

test("pruning a task session removes its pending queue and reports its entries", async () => {
  const fixture = await createSqliteTaskStoreHarness();
  const { scope } = fixture;
  const taskId = "retention-test";
  const task = { ...scope, taskId };
  const removed = createAgentSessionRecord({
    externalSessionId: "oldest",
    startedAt: "2026-10-07T10:00:00.000Z",
  });
  const retained = createAgentSessionRecord({ externalSessionId: "retained", startedAt: time });
  try {
    await run(fixture.store.diagnoseRepoStore(scope));
    insertRawTask({
      databasePath: fixture.databasePath,
      taskId,
      agentSessionsJson: JSON.stringify([
        removed,
        retained,
        ...Array.from({ length: 98 }, (_, index) => ({
          ...retained,
          externalSessionId: `session-${index}`,
        })),
      ]),
    });
    const store = createSqliteSessionMessageQueueStore({
      withHostDatabase: fixture.withHostDatabase,
      withDatabase: fixture.contextProvider,
    });
    for (const session of [removed, retained]) {
      const fileName = `${session.externalSessionId}.pdf`;
      const target = {
        ...scope,
        runnerId: session.runnerId,
        runtimeKind: session.runtimeKind,
        workingDirectory: session.workingDirectory,
        externalSessionId: session.externalSessionId,
        sessionScope: {
          kind: "workflow" as const,
          workspaceId: scope.workspaceId,
          taskId,
          role: session.role,
        },
      };
      const entry = {
        submissionId: session.externalSessionId,
        state: "queued" as const,
        queuedAt: time,
        parts: [
          {
            kind: "attachment" as const,
            attachment: {
              id: fileName,
              name: fileName,
              kind: "pdf" as const,
              path: `/queue/${fileName}`,
            },
          },
        ],
        error: null,
        unknownMessageId: null,
      };
      await run(
        store.write({
          target,
          before: { entries: [], pause: null },
          after: { entries: [entry], pause: null },
        }),
      );
    }
    const cleared: ClearedQueues[] = [];
    const tasks = createSqliteTaskRepository({
      contextProvider: fixture.contextProvider,
      onQueuesCleared: (result) => cleared.push(result),
    });
    await run(
      tasks.upsertAgentSession({
        ...task,
        ownershipScope: { catalogRevision: 0, workspaces: [scope] },
        session: {
          ...retained,
          externalSessionId: "newest",
          startedAt: "2026-10-09T10:00:00.000Z",
        },
      }),
    );

    const [saved] = await run(tasks.listAgentSessionsForTasks({ ...scope, taskIds: [taskId] }));
    expect(saved?.agentSessions.map(({ externalSessionId }) => externalSessionId)).not.toContain(
      removed.externalSessionId,
    );
    const recovered = await run(store.loadAndRecoverAll());
    expect(recovered.map(({ target }) => target.externalSessionId)).toEqual([
      retained.externalSessionId,
    ]);
    expect(cleared).toEqual([
      {
        keys: [expect.objectContaining({ externalSessionId: removed.externalSessionId })],
        entries: [
          {
            runnerId: removed.runnerId,
            workspaceId: scope.workspaceId,
            submissionId: removed.externalSessionId,
          },
        ],
      },
    ]);
  } finally {
    await fixture.cleanup();
  }
});

test("claims one head only after its last accepted turn completed", async () => {
  const fixture = await createSqliteTaskStoreHarness();
  try {
    const { scope } = fixture;
    await run(fixture.store.diagnoseRepoStore(scope));
    const taskId = "queue-claim";
    const record = createAgentSessionRecord({ ...sampleRef });
    insertRawTask({
      databasePath: fixture.databasePath,
      workspaceId: scope.workspaceId,
      taskId,
      agentSessionsJson: JSON.stringify([record]),
    });
    const target = {
      ...sampleRef,
      ...scope,
      sessionScope: { kind: "workflow" as const, ...scope, taskId, role: record.role },
    };
    const store = createSqliteSessionMessageQueueStore({
      withHostDatabase: fixture.withHostDatabase,
      withDatabase: fixture.contextProvider,
    });
    const turns = createSqliteAgentSessionTurnStore(fixture);
    const entry = {
      submissionId: "pending",
      queuedAt: time,
      state: "queued" as const,
      parts: [{ kind: "text" as const, text: "pending" }],
      error: null,
      unknownMessageId: null,
    };
    const before = { entries: [entry], pause: null };
    const after = { entries: [{ ...entry, state: "sending" as const }], pause: null };
    await run(store.write({ target, before: { entries: [], pause: null }, after: before }));
    const claim = (userMessageId: string) =>
      run(store.claim({ target, before, after }, { kind: "completed", userMessageId }));
    const accept = (userMessageId: string) =>
      run(
        turns.recordTurnStart({
          ...target,
          userMessageId,
          userMessageHash: "hash",
          startedAt: time,
        }),
      );
    const finish = (userMessageId: string) =>
      run(
        turns.recordTurnEnd(
          { ...target, userMessageId },
          { completedAt: time, outcome: "completed" },
        ),
      );
    await finish("never started");
    expect(await claim("never started")).toBeFalse();
    await accept("previous");
    await finish("previous");
    await accept("last");
    expect(await claim("previous")).toBeFalse();
    expect(await claim("last")).toBeFalse();
    await finish("last");
    expect((await Promise.all([claim("last"), claim("last")])).sort()).toEqual([false, true]);
  } finally {
    await fixture.cleanup();
  }
});

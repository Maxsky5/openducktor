import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { createHostEventBus } from "../../events/host-event-bus";
import { createLocalAttachmentAdapter } from "../../adapters/attachments/local-attachment-adapter";
import { createSqliteSessionMessageQueueStore } from "../../adapters/sqlite/sqlite-session-message-queue-store";
import { createSqliteHostDatabaseManager } from "../../adapters/sqlite/sqlite-task-repository-context";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  openHostDatabaseTestConnection,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import {
  foregroundEnd,
  ref,
  sessionState,
} from "../../application/agent-sessions/test-support/agent-message-delivery-harness";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract-fixtures";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { createNodeSessionMessageQueues } from "./node-session-message-queues";

test.each(["pause", "dispatch"] as const)(
  "logs a failed queue %s write without calling the host shutdown reporter",
  async (operation) => {
    const fixture = await createSqliteTaskStoreHarness({ repoPath: ref.repoPath });
    const databaseManager = createSqliteHostDatabaseManager({
      configDir: fixture.configDir,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: openHostDatabaseTestConnection,
    });
    const reported = Deferred.makeUnsafe<{ kind: "log" | "fatal"; message: string }>();
    let sends = 0;
    const ports: Parameters<typeof createNodeSessionMessageQueues>[0] = {
      defaultPorts: {
        configDir: { root: fixture.configDir, scope: "test" },
        git: createGitPortTestDouble({ canonicalizePath: Effect.succeed }),
        localAttachments: createLocalAttachmentAdapter(fixture.configDir),
        taskDatabase: databaseManager,
      },
      eventBus: createHostEventBus({
        report: ({ cause }) => {
          throw cause;
        },
      }),
      workspaceAdmissionService: { isWorkspaceBlocked: () => false },
      lifecycleLogger: {
        info: () => Effect.void,
        error: (message: string) =>
          Deferred.succeed(reported, { kind: "log" as const, message }).pipe(Effect.asVoid),
      },
      onBackgroundFailure: (error: Error) =>
        Deferred.succeed(reported, { kind: "fatal" as const, message: error.message }).pipe(
          Effect.asVoid,
        ),
      runtimeRegistry: { status: () => Effect.die("Unexpected runtime status read.") },
      runtimeDefinitions: { listRuntimeDefinitions: () => [] },
      commands: () => {
        throw new Error("Unexpected command.");
      },
      attachments: () => {
        throw new Error("Unexpected attachment.");
      },
      send: () =>
        Effect.sync(() => {
          sends += 1;
        }).pipe(Effect.andThen(Effect.die("Unexpected send."))),
    };
    const delivery = createNodeSessionMessageQueues(ports);
    const run = Effect.runPromise;
    try {
      await run(fixture.store.diagnoseRepoStore(fixture.scope));
      const taskId = "queue-failure";
      const session = createAgentSessionRecord({ ...ref });
      insertRawTask({
        databasePath: fixture.databasePath,
        taskId,
        agentSessionsJson: JSON.stringify([session]),
      });
      const store = createSqliteSessionMessageQueueStore(databaseManager);
      await run(
        store.write({
          target: {
            ...ref,
            sessionScope: {
              kind: "workflow",
              taskId,
              role: session.role,
              workspaceId: fixture.scope.workspaceId,
            },
          },
          before: { entries: [], pause: null },
          after: {
            entries: [
              {
                submissionId: "pending",
                queuedAt: "2026-10-08T10:00:00.000Z",
                parts: [{ kind: "text", text: "Wait for storage." }],
                state: "queued",
                error: null,
                unknownMessageId: null,
              },
            ],
            pause: null,
          },
        }),
      );
      await run(delivery.initialize());
      const database = new Database(fixture.databasePath);
      try {
        database.exec(`
          CREATE TRIGGER reject_queue_write BEFORE UPDATE ON session_message_queues
          BEGIN SELECT RAISE(ABORT, 'queue write unavailable'); END
        `);
      } finally {
        database.close();
      }

      await run(
        delivery.observeChanges(
          operation === "pause"
            ? [foregroundEnd("failed")]
            : [{ type: "session_upsert", session: sessionState({ activity: "idle" }) }],
        ),
      );
      if (operation === "dispatch") delivery.observeAttached(ref);

      expect(await run(Deferred.await(reported))).toMatchObject({
        kind: "log",
        message: expect.stringContaining("queue write unavailable"),
      });
      expect(delivery.listQueues(ref.repoPath)[0]?.entries[0]?.state).toBe("queued");
      expect(sends).toBe(0);
    } finally {
      await run(delivery.shutdown());
      await run(databaseManager.dispose());
      await fixture.cleanup();
    }
  },
);

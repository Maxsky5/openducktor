import { Database } from "bun:sqlite";
import { expect, onTestFinished } from "bun:test";
import type {
  WorkflowDocument,
  WorkflowDraftWrite,
  WorkflowRoleInput,
  WorkflowTaskRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createTestWorkflowLibraryStore } from "../../../test-support/workflow-library-fixtures";
import { createTaskWorkflowVersionCache } from "../../tasks/task-workflows";
import {
  createWorkflowLibraryService,
  type WorkflowDraftMutation,
} from "../workflow-library-service";
import type { WorkflowLibraryChange } from "../workflow-library-support";
import type { RunningTaskSession } from "../workflow-task-moves";

/**
 * A real workflow library service on a migrated SQLite database. It records the library events,
 * the draft writes, and the moved task publications. A test adds the running sessions.
 */
export const createWorkflowLibraryHarness = async () => {
  const cache = createTaskWorkflowVersionCache();
  const database = await createSqliteTaskStoreHarness({ taskWorkflows: cache });
  const running: RunningTaskSession[] = [];
  const movedPublications: WorkflowTaskRef[][] = [];
  const libraryEvents: WorkflowLibraryChange["scope"][] = [];
  const draftWrites: WorkflowDraftWrite[] = [];
  const service = createWorkflowLibraryService({
    store: createTestWorkflowLibraryStore({ ...database, cache }),
    runningTaskSessions: () => Effect.succeed([...running]),
    publishMovedTasks: (tasks) => Effect.sync(() => void movedPublications.push([...tasks])),
    publishLibraryChanged: (change) => {
      libraryEvents.push(change.scope);
      if (change.scope === "draft")
        draftWrites.push({
          workflowId: change.workflowId,
          draftUpdatedAtMs: change.draftUpdatedAtMs,
        });
    },
  });
  /** Adds a task of the harness workspace on a workflow version. */
  const insertTask = (taskId: string, status: string, workflowId: string, version: number) => {
    const connection = new Database(database.databasePath);
    try {
      connection.run(
        "insert into tasks (workspace_id,id,title,description,status,issue_type,priority,created_at_ms,updated_at_ms,workflow_id,workflow_version) values (?,?,?,'',?,'task',2,0,0,?,?)",
        [database.workspaceId, taskId, `Task ${taskId}`, status, workflowId, version],
      );
    } finally {
      connection.close();
    }
  };
  return { database, service, running, movedPublications, libraryEvents, draftWrites, insertTask };
};

export const designer = (overrides: Partial<WorkflowRoleInput> = {}): WorkflowRoleInput => ({
  id: "designer",
  label: "Designer",
  tools: [],
  workspaceAccess: "read",
  runtimeScopes: ["workspace"],
  instructions: "Design the screens.",
  ...overrides,
});

/** A mutation that sets the label of the workflow. */
export const relabel =
  (label: string): WorkflowDraftMutation<{ label: string }> =>
  ({ document }) => ({
    ok: true,
    document: { ...document, definition: { ...document.definition, label } },
    summary: { label },
  });

/** A document with a `design` state that version 2 removes. */
export const withDesignState = (document: WorkflowDocument): WorkflowDocument => ({
  ...document,
  definition: {
    ...document.definition,
    states: [
      ...document.definition.states.slice(0, 1),
      { id: "design", label: "Design" },
      ...document.definition.states.slice(1),
    ],
  },
});

/** The harness with the helpers of the library service tests. The end of the test cleans it up. */
export const createWorkflowLibraryTestKit = async () => {
  const { database: harness, ...library } = await createWorkflowLibraryHarness();
  onTestFinished(() => harness.cleanup());
  const { service, running, movedPublications, libraryEvents, draftWrites, insertTask } = library;
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
  /** Runs at a clock that stays at time 0, so every write falls in the same millisecond. */
  const runAtFixedTime = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));
  const fail = async <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) => {
    const result = await Effect.runPromise(Effect.result(effect));
    if (result._tag === "Success") throw new Error("The command succeeded.");
    return result.failure;
  };
  const deleteTask = (taskId: string) => {
    const database = new Database(harness.databasePath);
    try {
      database.run("delete from tasks where id = ?", [taskId]);
    } finally {
      database.close();
    }
  };
  const taskVersion = (taskId: string) => {
    const database = new Database(harness.databasePath);
    try {
      return database
        .query<{ workflow_version: number | null }, [string]>(
          "select workflow_version from tasks where id = ?",
        )
        .get(taskId)?.workflow_version;
    } finally {
      database.close();
    }
  };
  /** A new workflow whose draft binds a role. */
  const draftWithRole = async (roleId: string) => {
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const { document } = await run(service.document({ workflowId }));
    document.definition.roles.push({ id: roleId, writes: [] });
    await run(service.saveDraft({ workflowId, document }));
    return workflowId;
  };
  /** A published workflow with a `design` state, and its draft without that state. */
  const publishedWithDraft = async () => {
    const { workflowId } = await run(service.create({ name: "Design flow" }));
    const draft = (await run(service.document({ workflowId }))).document;
    await run(service.saveDraft({ workflowId, document: withDesignState(draft) }));
    expect(await run(service.publish({ workflowId, moveTasks: [] }))).toEqual({
      outcome: "published",
      version: 1,
      movedCount: 0,
    });
    await run(service.saveDraft({ workflowId, document: draft }));
    return workflowId;
  };
  return {
    harness,
    service,
    running,
    movedPublications,
    libraryEvents: () => libraryEvents.length,
    eventScopes: () => [...libraryEvents],
    draftWrites: () => [...draftWrites],
    run,
    runAtFixedTime,
    fail,
    insertTask,
    deleteTask,
    taskVersion,
    draftWithRole,
    publishedWithDraft,
  };
};

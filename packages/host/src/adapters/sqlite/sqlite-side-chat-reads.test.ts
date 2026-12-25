import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import { openSqliteDrizzleConnection } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import type { SideChatStorePort } from "../../ports/side-chat-store-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { hostDatabaseSchema } from "./sqlite-host-database-schema";
import { workspaces } from "./sqlite-host-settings-schema";
import { createSqliteSideChatStore } from "./sqlite-side-chat-store";
import { createSqliteRuntimeHandoffStore } from "./sqlite-runtime-handoffs";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  type SqliteTaskStoreTestHarness,
} from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";

const run = Effect.runPromise;
type Subagent = NonNullable<Parameters<SideChatStorePort["create"]>[0]["subagent"]>;

// Text that JSON escapes, so that a key of another encoding cannot match.
const SPECIAL = `é "quoted" \\ back\tslash/🙂`;
const REPO = `/repo/${SPECIAL}`;
const NESTED = `nested ${SPECIAL}`;

const chat = (id: string, archivedAt: number | null = null): WorkspaceSession => ({
  id,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: `${id}-native`,
  roleSnapshot: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: REPO },
  selectedModel: null,
  targetBranch: null,
  manualTitle: id,
  generatedTitle: null,
  createdAt: 1,
  updatedAt: 2,
  archivedAt,
});

const subagent = (id: string): Subagent => ({
  title: id,
  delegation: {
    clientRequestId: `${id}-request`,
    firstRunId: `${id}-run`,
    requestFingerprint: "e".repeat(64),
    binding: {
      rolePolicy: { tools: [], readOnly: true },
      native: [{ kind: "claude", policy: {} }],
      mcpTools: [],
    },
  },
});

describe("reads that separate chats from side chats", () => {
  let h: SqliteTaskStoreTestHarness;
  const other = { workspaceId: "fairnest-other" };

  const seed = async () => {
    const { scope } = h;
    const chats = createSqliteWorkspaceSessionStore(h);
    const side = createSqliteSideChatStore(h.contextProvider);
    const ownershipScope = { catalogRevision: 0, workspaces: [scope] };
    await run(
      h.withHostDatabase("test.registerPeer", (session) =>
        session.execute(
          (db) =>
            db.insert(workspaces).values({
              ...other,
              workspaceName: "Other",
              branchPrefix: "odt",
              defaultTargetBranch: "main",
              closed: false,
            }),
          "test.registerPeer",
        ),
      ),
    );
    const workspaceChat = (sessionId: string) => ({
      ...scope,
      kind: "workspace_session" as const,
      sessionId,
    });
    const link = (id: string, parentId: string, delegated: boolean) =>
      run(
        side.create({
          id: `${id}-link`,
          ownershipScope,
          parent: workspaceChat(parentId),
          child: workspaceChat(id),
          session: chat(id),
          ...(delegated && { subagent: subagent(id) }),
        }),
      );
    for (const id of ["parent", "archived"])
      await run(chats.create({ ...scope, ownershipScope, session: chat(id) }));
    await link("side", "parent", false);
    await link("subagent", "parent", true);
    await link(NESTED, "subagent", true);
    await link("archived-side", "archived", false);
    await link("archived-subagent", "archived", true);
    await run(chats.archive({ ...workspaceChat("archived"), archivedAt: 5 }));

    // The other workspace uses the IDs of a side chat and of a subagent for ordinary chats.
    for (const id of ["side", "subagent"])
      await run(
        chats.create({
          ...other,
          ownershipScope: { catalogRevision: 0, workspaces: [other] },
          session: chat(id),
        }),
      );

    // A task side chat has no workspace session ID.
    const first = createAgentSessionRecord({
      externalSessionId: "task-root",
      runtimeKind: "codex",
      workingDirectory: REPO,
    });
    insertRawTask({
      databasePath: h.databasePath,
      taskId: "task",
      agentSessionsJson: JSON.stringify([first]),
    });
    const parent = { ...scope, kind: "task_session" as const, taskId: "task", role: first.role };
    for (const delegated of [false, true]) {
      const id = delegated ? "task-subagent" : "task-side";
      const session = { ...first, externalSessionId: id };
      await run(
        side.create({
          id: `${id}-link`,
          ownershipScope,
          parent: { ...parent, first },
          child: { ...parent, first: session },
          session,
          ...(delegated && { subagent: subagent(id) }),
        }),
      );
    }
    const to = { runtimeKind: "claude" as const, externalSessionId: "task-subagent-next" };
    const delegation = subagent("task-subagent").delegation;
    await run(
      createSqliteRuntimeHandoffStore(h.contextProvider).commit({
        chat: { ...parent, first: { ...first, externalSessionId: "task-subagent" } },
        acceptedAt: 6,
        contextPrefix: null,
        model: { runtimeKind: "claude", providerId: "claude", modelId: "opus" },
        subagent: { subagentId: "task-subagent-link", binding: delegation.binding },
        link: {
          runnerId: TEST_RUNNER_ID,
          from: {
            runtimeKind: "codex",
            externalSessionId: "task-subagent",
            workingDirectory: REPO,
          },
          to: { ...to, workingDirectory: REPO },
          firstMessageId: "handoff",
          partialHistory: false,
        },
      }),
    );
  };

  beforeEach(async () => {
    h = await createSqliteTaskStoreHarness();
    await seed();
  });
  afterEach(async () => {
    await h.cleanup();
  });

  test("lists only ordinary chats, also with a task side chat and equal IDs in another workspace", async () => {
    const chats = createSqliteWorkspaceSessionStore(h);
    const ids = (records: { id: string }[]) => records.map(({ id }) => id).toSorted();
    expect((await run(chats.listIds(h.scope))).toSorted()).toEqual(["archived", "parent"]);
    expect(ids(await run(chats.listActive(h.scope)))).toEqual(["parent"]);
    expect(ids(await run(chats.listArchived(h.scope)))).toEqual(["archived"]);
    expect((await run(chats.listIds(other))).toSorted()).toEqual(["side", "subagent"]);
    expect(ids(await run(chats.listActive(other)))).toEqual(["side", "subagent"]);
    expect(await run(chats.listArchived(other))).toEqual([]);
  });

  test("finds the subagent and the parent of each saved session in its own workspace", async () => {
    const chats = createSqliteWorkspaceSessionStore(h);
    const side = createSqliteSideChatStore(h.contextProvider);
    const both = [h.scope, other];
    const roots = await run(chats.listLiveSessionRoots({ workspaces: both }));
    expect(
      roots
        .map(({ sessionScope, externalSessionId }) => [
          sessionScope.workspaceId,
          externalSessionId,
          sessionScope.subagent?.subagentId,
        ])
        .toSorted(),
    ).toEqual(
      [
        ["fairnest", "parent-native", undefined],
        ["fairnest", "side-native", undefined],
        ["fairnest", "subagent-native", "subagent-link"],
        ["fairnest", `${NESTED}-native`, `${NESTED}-link`],
        ["fairnest", "task-root", undefined],
        ["fairnest", "task-side", undefined],
        ["fairnest", "task-subagent", "task-subagent-link"],
        ["fairnest", "task-subagent-next", "task-subagent-link"],
        ["fairnest-other", "side-native", undefined],
        ["fairnest-other", "subagent-native", undefined],
      ].toSorted(),
    );
    const delegated = async (scope: { workspaceId: string }) =>
      (await run(chats.listRuntimeOwners(scope)))
        .filter((owner) => owner.delegated)
        .map(({ externalSessionId }) => externalSessionId)
        .toSorted();
    expect(await delegated(h.scope)).toEqual(
      [
        "archived-subagent-native",
        "subagent-native",
        `${NESTED}-native`,
        "task-subagent",
        "task-subagent-next",
      ].toSorted(),
    );
    expect(await delegated(other)).toEqual([]);
    const owned = await run(chats.listForWorktreeOwnership({ workspaces: both }));
    expect(
      owned
        .filter(({ sideChatParentKey }) => sideChatParentKey)
        .map(({ workspaceId, id, sideChatParentKey }) => [
          workspaceId,
          id,
          JSON.parse(sideChatParentKey ?? "").sessionId,
        ])
        .toSorted(),
    ).toEqual(
      [
        ["fairnest", "side", "parent"],
        ["fairnest", "subagent", "parent"],
        ["fairnest", NESTED, "subagent"],
        ["fairnest", "archived-side", "archived"],
        ["fairnest", "archived-subagent", "archived"],
      ].toSorted(),
    );
    expect(owned).toHaveLength(9);
    const bySession = (scope: { workspaceId: string }, externalSessionId: string) =>
      run(
        side.findBySession({
          ...scope,
          runnerId: TEST_RUNNER_ID,
          runtimeKind: "codex",
          workingDirectory: REPO,
          externalSessionId,
        }),
      );
    expect((await bySession(h.scope, `${NESTED}-native`))?.id).toBe(`${NESTED}-link`);
    expect(await bySession(h.scope, "parent-native")).toBeNull();
    expect(await bySession(other, "subagent-native")).toBeNull();
  });

  test("reads side chats once, or through the index of the child key", async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { session } = yield* openSqliteDrizzleConnection({
            databasePath: h.databasePath,
            configureWal: false,
            config: {
              schema: hostDatabaseSchema,
              logger: { logQuery: (sql, params) => void queries.push({ sql, params }) },
            },
          });
          const contextProvider: typeof h.contextProvider = (scope, operation, use) =>
            h.contextProvider(scope, operation, (context) => use({ ...context, session }));
          const chats = createSqliteWorkspaceSessionStore({
            contextProvider,
            workspacesProvider: (scopes, operation, use) =>
              h.workspacesProvider(scopes, operation, (context) => use({ ...context, session })),
          });
          yield* chats.listIds(h.scope);
          yield* chats.listActive(h.scope);
          yield* chats.listArchived(h.scope);
          yield* chats.listLiveSessionRoots({ workspaces: [h.scope] });
          yield* chats.listRuntimeOwners(h.scope);
          yield* chats.listForWorktreeOwnership({ workspaces: [h.scope] });
          yield* createSqliteSideChatStore(contextProvider).findBySession({
            ...h.scope,
            runnerId: TEST_RUNNER_ID,
            runtimeKind: "codex",
            workingDirectory: REPO,
            externalSessionId: "subagent-native",
          });
        }),
      ),
    );
    const reads = queries.filter(
      ({ sql }) => /"side_chats"/.test(sql) && /"(workspace|task)_sessions"/.test(sql),
    );
    expect(reads).toHaveLength(8);
    const database = new Database(h.databasePath, { readonly: true });
    try {
      for (const { sql, params } of reads) {
        const plan = database
          .query<{ id: number; parent: number; detail: string }, string[]>(
            `EXPLAIN QUERY PLAN ${sql}`,
          )
          .all(...params.map(String));
        const details = new Map(plan.map(({ id, detail }) => [id, detail]));
        const access = plan.filter(({ detail }) => /^(SEARCH|SCAN) side_chats\b/.test(detail));
        expect(access.length).toBeGreaterThan(0);
        for (const { parent, detail } of access)
          if (!details.get(parent)?.startsWith("LIST SUBQUERY"))
            expect(detail).toContain("(workspace_id=? AND child_key=?)");
      }
    } finally {
      database.close();
    }
  });
});

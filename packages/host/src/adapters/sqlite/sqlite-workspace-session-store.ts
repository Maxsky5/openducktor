import { ordinaryWorkspaceSession, readWorkspaceSessionChildren } from "./sqlite-side-chat-links";
import { publishSideChatRecords, type SideChatPublisher } from "./sqlite-side-chat-records";
import type { ClearedQueues } from "../../ports/session-message-queue-store-port";
import { clearWorkspaceSessionMessageQueues } from "./sqlite-session-message-queues";
import { listRuntimeSessionOwners } from "./sqlite-runtime-session-owners";
import {
  NO_PROJECT_WORKSPACE_ID,
  type WorkspaceSession,
  workspaceSessionSchema,
  workspaceSessionRenameInputSchema,
} from "@openducktor/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type {
  RuntimeSessionMatch,
  WorkspaceSessionStorePort,
  WorkspaceSessionStoreRef,
  WorkspaceSessionStoreScope,
} from "../../ports/workspace-session-store-port";
import {
  readWorkspaceSet,
  type SqliteTaskRepositoryContextProvider,
  type SqliteWorkspacesReadProvider,
} from "./sqlite-task-repository-context";
import { sqliteValues } from "./sqlite-parameters";
import { requireWorkspaceTarget } from "../../domain/workspace-sessions/workspace-session-target";
import { saveSessionFolderState } from "./sqlite-session-folder-state";
import {
  readLiveSessionRoots,
  readWorktreeOwnershipChats,
} from "./sqlite-workspace-ownership-reads";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { workspaceSessions } from "./sqlite-workspace-session-schema";
import {
  getRecord,
  readArchivedWorkspaceSessions,
  decodeRecord,
  readActiveWorkspaceSessions,
  encodeWorkspaceSessionRecord,
  validateWorkspaceSessionRecord as validateRecord,
  workspaceSessionScope,
} from "./sqlite-workspace-session-reads";
import { normalizeSessionMcpServerOverrides } from "./sqlite-session-model-columns";
import { assertRuntimeOwnershipScope } from "./sqlite-runtime-ownership-scope";
import {
  insertWorkspaceSession,
  parseActivity,
  withActivityTimestamps,
  withPullRequestMergeAction,
} from "./sqlite-workspace-session-record-changes";

export const createSqliteWorkspaceSessionStore = ({
  contextProvider,
  workspacesProvider,
  onQueuesCleared,
  publishSideChat,
}: {
  publishSideChat?: SideChatPublisher | undefined;
  contextProvider: SqliteTaskRepositoryContextProvider;
  workspacesProvider: SqliteWorkspacesReadProvider;
  onQueuesCleared?: ((result: ClearedQueues) => void) | undefined;
}): WorkspaceSessionStorePort => {
  const withDatabase = <A>(
    scope: WorkspaceSessionStoreScope,
    operation: string,
    use: (session: HostDatabaseSession) => Effect.Effect<A, unknown>,
  ) => contextProvider(scope, operation, ({ session }) => use(session));

  const update = (
    ref: WorkspaceSessionStoreRef & {
      worktreeOrigin?: import("../../ports/workspace-session-store-port").WorktreeOrigin;
    },
    operation: string,
    change: (current: WorkspaceSession) => WorkspaceSession,
  ) =>
    withDatabase(ref, operation, (session) =>
      session.transaction(operation, (transaction) =>
        Effect.gen(function* () {
          const current = yield* getRecord(transaction, ref.workspaceId, ref.sessionId);
          const changed = yield* Effect.try({
            try: () => change(current),
            catch: (cause) =>
              new HostValidationError({ message: "Invalid Workspace Session update.", cause }),
          });
          const next = yield* validateRecord(changed);
          yield* requireWorkspaceTarget(ref.workspaceId, next.executionTarget);
          const row = encodeWorkspaceSessionRecord(ref.workspaceId, next);
          const didChange =
            JSON.stringify(row) !==
            JSON.stringify(encodeWorkspaceSessionRecord(ref.workspaceId, current));
          if (didChange) {
            yield* transaction.execute(
              (database) =>
                database
                  .update(workspaceSessions)
                  .set({
                    ...row,
                    ...(ref.worktreeOrigin && { worktreeOrigin: ref.worktreeOrigin }),
                  })
                  .where(workspaceSessionScope(ref.workspaceId, ref.sessionId)),
              operation,
            );
          }
          const target = next.executionTarget;
          // The state describes the folder on the disk, so each record of the folder gets it.
          if (
            target.kind === "session_folder" &&
            JSON.stringify(target) !== JSON.stringify(current.executionTarget)
          )
            yield* saveSessionFolderState(transaction, next.runnerId, target);
          if (current.archivedAt !== next.archivedAt) {
            const links = yield* readWorkspaceSessionChildren(transaction, ref);
            for (const { child } of links) {
              if (child.kind !== "workspace_session")
                return yield* new HostValidationError({ message: "Invalid side chat owner." });
              yield* transaction.execute(
                (db) =>
                  db
                    .update(workspaceSessions)
                    .set({
                      archivedAt: next.archivedAt,
                      executionKind: row.executionKind,
                      branchName: row.branchName,
                      workingDirectory: row.workingDirectory,
                      worktreeState: row.worktreeState,
                    })
                    .where(workspaceSessionScope(ref.workspaceId, child.sessionId)),
                "sideChats.access",
              );
              if (next.archivedAt !== null)
                yield* clearWorkspaceSessionMessageQueues(transaction, child, onQueuesCleared);
            }
            yield* publishSideChatRecords(transaction, ref, links, publishSideChat);
          }
          if (current.archivedAt === null && next.archivedAt !== null)
            yield* clearWorkspaceSessionMessageQueues(transaction, ref, onQueuesCleared);
          return next;
        }),
      ),
    );

  return {
    listForWorktreeOwnership: ({ workspaces, runnerId }) =>
      readWorkspaceSet(
        workspacesProvider,
        workspaces,
        "ownership",
        "workspaceSessionStore.worktreeOwners",
        ({ session, workspaceIds }) => readWorktreeOwnershipChats(session, workspaceIds, runnerId),
      ),
    listLiveSessionRoots: ({ workspaces }) =>
      readWorkspaceSet(
        workspacesProvider,
        workspaces,
        "open",
        "workspaceSessionStore.liveRoots",
        ({ session, workspaceIds }) => readLiveSessionRoots(session, workspaceIds),
      ),
    listRuntimeOwners: ({ ownershipScope, filter, ...scope }) =>
      readWorkspaceSet(
        workspacesProvider,
        [scope],
        "ownership",
        "workspaceSessionStore.owners",
        ({ session }) =>
          Effect.gen(function* () {
            const ids =
              ownershipScope === undefined
                ? [scope.workspaceId]
                : yield* assertRuntimeOwnershipScope(session, ownershipScope, scope);
            return yield* listRuntimeSessionOwners(session, ids, filter);
          }),
      ),
    importSession: (input) =>
      withDatabase(input, "workspaceSessionStore.import", (session) =>
        session.transaction("workspaceSessionStore.import", (transaction) =>
          Effect.gen(function* () {
            const record = yield* validateRecord(input.session);
            yield* requireWorkspaceTarget(input.workspaceId, record.executionTarget);
            if (record.externalSessionId === null)
              return yield* new HostValidationError({
                field: "externalSessionId",
                message: "An imported session requires a native conversation ID.",
              });
            const workspaceIds = yield* assertRuntimeOwnershipScope(
              transaction,
              input.ownershipScope,
              input,
            );
            const [owner] = yield* listRuntimeSessionOwners(transaction, workspaceIds, {
              runnerId: record.runnerId,
              runtimeKind: record.runtimeKind,
              externalSessionIds: [record.externalSessionId],
            });
            if (owner) {
              if (owner.workspaceId !== input.workspaceId)
                return yield* new HostValidationError({
                  field: "externalSessionId",
                  message: `This conversation belongs to workspace ${owner.workspaceId}. Open it from that workspace.`,
                });
              if (owner.kind === "workspace" && !owner.archived)
                return {
                  session: yield* getRecord(transaction, input.workspaceId, owner.sessionId),
                  created: false,
                };
              return yield* new HostValidationError({
                field: "externalSessionId",
                message:
                  owner.kind === "task"
                    ? `This conversation belongs to task ${owner.taskId} (${owner.role}). Open it from that task.`
                    : "This conversation belongs to an archived session. Restore it from archived sessions.",
              });
            }
            yield* transaction.execute(
              (db) =>
                db
                  .insert(workspaceSessions)
                  .values(encodeWorkspaceSessionRecord(input.workspaceId, record)),
              "workspaceSessionStore.import",
            );
            return { session: record, created: true };
          }),
        ),
      ),
    get: (input) =>
      withDatabase(input, "workspaceSessionStore.get", (session) =>
        getRecord(session, input.workspaceId, input.sessionId),
      ),
    listSideChatIds: (ref) =>
      withDatabase(ref, "workspaceSessionStore.children", (session) =>
        session.readTransaction("workspaceSessionStore.children", (tx) =>
          readWorkspaceSessionChildren(tx, ref).pipe(
            Effect.map((links) =>
              links.flatMap(({ child }) =>
                child.kind === "workspace_session" ? [child.sessionId] : [],
              ),
            ),
          ),
        ),
      ),
    listIds: (input) =>
      withDatabase(input, "workspaceSessionStore.listIds", (session) =>
        session
          .execute(
            (database) =>
              database
                .select({ id: workspaceSessions.id })
                .from(workspaceSessions)
                .where(
                  and(
                    workspaceSessionScope(input.workspaceId),
                    ordinaryWorkspaceSession(input.workspaceId),
                  ),
                ),
            "workspaceSessionStore.listIds",
          )
          .pipe(Effect.map((rows) => rows.map(({ id }) => id))),
      ),
    listActive: (input) =>
      withDatabase(input, "workspaceSessionStore.listActive", (session) =>
        readActiveWorkspaceSessions(session, input.workspaceId),
      ),
    listArchived: (input) =>
      withDatabase(input, "workspaceSessionStore.listArchived", (session) =>
        readArchivedWorkspaceSessions(session, input.workspaceId),
      ),
    findByRuntimeSession: ({ workspaces, runnerId, runtimeKind, externalSessionId }) =>
      readWorkspaceSet(
        workspacesProvider,
        workspaces,
        "open",
        "workspaceSessionStore.findByRuntimeSession",
        ({ session, workspaceIds }) =>
          Effect.gen(function* () {
            const rows = yield* session.execute(
              (database) =>
                database
                  .select()
                  .from(workspaceSessions)
                  .where(
                    and(
                      inArray(workspaceSessions.workspaceId, sqliteValues(workspaceIds)),
                      eq(workspaceSessions.runnerId, runnerId),
                      eq(workspaceSessions.runtimeKind, runtimeKind),
                      eq(workspaceSessions.externalSessionId, externalSessionId),
                    ),
                  ),
              "workspaceSessionStore.findByRuntimeSession",
            );
            const matches: RuntimeSessionMatch[] = [];
            for (const scope of workspaces) {
              const row = rows.find((candidate) => candidate.workspaceId === scope.workspaceId);
              if (row) matches.push({ ...scope, session: yield* decodeRecord(row) });
            }
            return matches;
          }),
      ),
    create: (input) =>
      withDatabase(input, "workspaceSessionStore.create", (session) =>
        session.transaction("workspaceSessionStore.create", (transaction) =>
          Effect.gen(function* () {
            const record = input.session;
            if (record.externalSessionId !== null) {
              const workspaceIds = yield* assertRuntimeOwnershipScope(
                transaction,
                input.ownershipScope,
                input,
              );
              const [owner] = yield* listRuntimeSessionOwners(transaction, workspaceIds, {
                runnerId: record.runnerId,
                runtimeKind: record.runtimeKind,
                externalSessionIds: [record.externalSessionId],
              });
              if (owner)
                return yield* new HostValidationError({
                  field: "externalSessionId",
                  message: "This runtime conversation already belongs to a session or task.",
                });
            }
            return yield* insertWorkspaceSession(transaction, input);
          }),
        ),
      ),
    bindRuntimeSession: (input) =>
      withDatabase(input, "workspaceSessionStore.bindRuntimeSession", (session) =>
        session.transaction("workspaceSessionStore.bindRuntimeSession", (transaction) =>
          Effect.gen(function* () {
            const current = yield* getRecord(transaction, input.workspaceId, input.sessionId);
            if (current.externalSessionId === input.externalSessionId) return current;
            if (current.externalSessionId !== null || current.archivedAt !== null) {
              return yield* new HostValidationError({
                field: "sessionId",
                message: "Only an active draft can bind a runtime session.",
              });
            }
            const workspaceIds = yield* assertRuntimeOwnershipScope(
              transaction,
              input.ownershipScope,
              input,
            );
            const [owner] = yield* listRuntimeSessionOwners(transaction, workspaceIds, {
              runnerId: current.runnerId,
              runtimeKind: current.runtimeKind,
              externalSessionIds: [input.externalSessionId],
            });
            if (owner)
              return yield* new HostValidationError({
                field: "externalSessionId",
                message: "This runtime conversation already belongs to another session or task.",
              });
            const next = yield* validateRecord({
              ...current,
              externalSessionId: input.externalSessionId,
            });
            yield* transaction.execute(
              (database) =>
                database
                  .update(workspaceSessions)
                  .set(encodeWorkspaceSessionRecord(input.workspaceId, next))
                  .where(workspaceSessionScope(input.workspaceId, input.sessionId)),
              "workspaceSessionStore.bindRuntimeSession",
            );
            return next;
          }),
        ),
      ),
    unbindRuntimeSession: (input) =>
      update(input, "workspaceSessionStore.unbindRuntimeSession", (current) => {
        if (current.externalSessionId !== input.externalSessionId || current.archivedAt !== null)
          throw new HostValidationError({
            field: "sessionId",
            message: "The runtime session of this Workspace Session changed.",
          });
        return { ...current, externalSessionId: null };
      }),
    setSessionFolderState: ({ runnerId, ...state }) =>
      withDatabase(
        { workspaceId: NO_PROJECT_WORKSPACE_ID },
        "workspaceSessionStore.folderState",
        (session) => saveSessionFolderState(session, runnerId, state).pipe(Effect.asVoid),
      ),
    setExecutionTarget: (input) =>
      update(input, "workspaceSessionStore.setExecutionTarget", (current) => ({
        ...current,
        executionTarget: input.executionTarget,
      })),
    rename: (input) =>
      update(input, "workspaceSessionStore.rename", (current) => {
        const title = workspaceSessionRenameInputSchema.shape.manualTitle.parse(input.manualTitle);
        return { ...current, manualTitle: title || null };
      }),
    setPersistedTitle: (input) =>
      update(input, "workspaceSessionStore.setPersistedTitle", (current) => ({
        ...current,
        manualTitle: workspaceSessionSchema.shape.manualTitle.parse(input.manualTitle),
      })),
    archive: (input) =>
      update(input, "workspaceSessionStore.archive", (current) => ({
        ...current,
        archivedAt: current.archivedAt ?? input.archivedAt,
        executionTarget: input.executionTarget ?? current.executionTarget,
      })),
    restore: (input) =>
      update(input, "workspaceSessionStore.restore", (current) => {
        const restored = {
          ...current,
          archivedAt: null,
          executionTarget: input.executionTarget ?? current.executionTarget,
        };
        return input.pullRequestMergeAction === undefined
          ? restored
          : withPullRequestMergeAction(restored, input.pullRequestMergeAction);
      }),
    setPullRequest: (input) =>
      update(input, "workspaceSessionStore.setPullRequest", (current) => ({
        ...current,
        pullRequest: input.pullRequest,
      })),
    setPullRequestMergeAction: (input) =>
      update(input, "workspaceSessionStore.setPullRequestMergeAction", (current) =>
        withPullRequestMergeAction(current, input.pullRequestMergeAction),
      ),
    setTargetBranch: (input) =>
      update(input, "workspaceSessionStore.setTargetBranch", (current) => ({
        ...current,
        targetBranch: input.targetBranch,
      })),
    setSelectedModel: (input) =>
      update(input, "workspaceSessionStore.setSelectedModel", (current) => ({
        ...current,
        selectedModel: input.selectedModel,
      })),
    setMcpServerOverrides: (input) =>
      update(input, "workspaceSessionStore.setMcpServerOverrides", (current) => {
        const normalized =
          input.mcpServerOverrides === null
            ? undefined
            : normalizeSessionMcpServerOverrides(input.mcpServerOverrides);
        const { mcpServerOverrides: _previous, ...rest } = current;
        return normalized ? { ...rest, mcpServerOverrides: normalized } : rest;
      }),
    setGeneratedTitle: (input) =>
      update(input, "workspaceSessionStore.setGeneratedTitle", (current) => ({
        ...current,
        generatedTitle: input.generatedTitle,
      })),
    recordAcceptedMessage: (input) =>
      parseActivity({ type: "user_message", occurredAt: input.occurredAt }).pipe(
        Effect.flatMap((activity) =>
          update(input, "workspaceSessionStore.recordAcceptedMessage", (current) => ({
            ...withActivityTimestamps(current, activity.occurredAt),
            generatedTitle: current.generatedTitle ?? input.generatedTitle,
            selectedModel: input.selectedModel ?? current.selectedModel,
          })),
        ),
      ),
    recordActivity: (input) =>
      parseActivity(input.activity).pipe(
        Effect.flatMap((activity) =>
          update(input, "workspaceSessionStore.recordActivity", (current) =>
            withActivityTimestamps(current, activity.occurredAt),
          ),
        ),
      ),
  };
};

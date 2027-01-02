import { ordinaryWorkspaceSession } from "./sqlite-side-chat-links";
import {
  parseSessionMcpServerOverrides,
  selectedModelColumns,
  serializeSessionMcpServerOverrides,
} from "./sqlite-session-model-columns";
import {
  pullRequestSchema,
  resolveRuntimeProfileId,
  WORKSPACE_SESSION_ARCHIVE_LIMIT,
  workspaceSessionSchema,
  type WorkspaceSession,
  type WorkspaceSessionExecutionTarget,
} from "@openducktor/contracts";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { HostResourceError, HostValidationError } from "../../effect/host-errors";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { type WorkspaceSessionRow, workspaceSessions } from "./sqlite-workspace-session-schema";
import { readWorkspaceHandoffLinks } from "./sqlite-runtime-handoffs";

export const workspaceSessionScope = (workspaceId: string, sessionId?: string) =>
  and(
    eq(workspaceSessions.workspaceId, workspaceId),
    sessionId === undefined ? undefined : eq(workspaceSessions.id, sessionId),
  );

/** Parses a record and fills its runtime profile from the selected model. */
export const validateWorkspaceSessionRecord = (value: WorkspaceSession) =>
  Effect.try({
    try: () => {
      const parsed = workspaceSessionSchema.parse(value);
      const runtimeProfileId = resolveRuntimeProfileId(
        parsed.runtimeKind,
        parsed.runtimeProfileId ?? parsed.selectedModel?.runtimeProfileId,
      );
      return {
        ...parsed,
        runtimeProfileId,
        selectedModel: parsed.selectedModel ? { ...parsed.selectedModel, runtimeProfileId } : null,
      };
    },
    catch: (cause) =>
      new HostValidationError({ message: "Invalid Workspace Session record.", cause }),
  });

const savedFolderState = (target: WorkspaceSessionExecutionTarget) => {
  switch (target.kind) {
    case "local_repo_root":
      return null;
    case "local_worktree":
      return target.worktreeState;
    case "session_folder":
      return target.folderState;
  }
};

const executionTargetOf = (row: WorkspaceSessionRow) => {
  const { executionKind: kind, workingDirectory, branchName, worktreeState } = row;
  switch (kind) {
    case "local_repo_root":
      return { kind, workingDirectory };
    case "local_worktree":
      return { kind, workingDirectory, branchName, worktreeState };
    case "session_folder":
      return { kind, workingDirectory, folderState: worktreeState };
  }
};

export const encodeWorkspaceSessionRecord = (
  workspaceId: string,
  record: WorkspaceSession,
): Omit<WorkspaceSessionRow, "worktreeOrigin"> & { worktreeOrigin: null | undefined } => ({
  worktreeOrigin:
    record.executionTarget.kind === "local_worktree" &&
    record.executionTarget.worktreeState === "present"
      ? undefined
      : null,
  workspaceId,
  id: record.id,
  runtimeKind: record.runtimeKind,
  runtimeProfileId: resolveRuntimeProfileId(
    record.runtimeKind,
    record.runtimeProfileId ?? record.selectedModel?.runtimeProfileId,
  ),
  runnerId: record.runnerId,
  externalSessionId: record.externalSessionId,
  executionKind: record.executionTarget.kind,
  workingDirectory: record.executionTarget.workingDirectory,
  branchName:
    record.executionTarget.kind === "local_worktree" ? record.executionTarget.branchName : null,
  worktreeState: savedFolderState(record.executionTarget),
  roleSnapshotId: record.roleSnapshot?.id ?? null,
  roleSnapshotName: record.roleSnapshot?.name ?? null,
  roleSnapshotSystemPrompt: record.roleSnapshot?.systemPrompt ?? null,
  ...selectedModelColumns(record.selectedModel),
  generatedTitle: record.generatedTitle,
  manualTitle: record.manualTitle,
  targetBranch: record.targetBranch?.branch ?? null,
  targetRemote: record.targetBranch?.remote ?? null,
  createdAt: record.createdAt,
  lastActivityAt: record.lastActivityAt ?? null,
  updatedAt: record.updatedAt,
  archivedAt: record.archivedAt,
  mcpServerOverrides: serializeSessionMcpServerOverrides(record.mcpServerOverrides),
  pullRequest: record.pullRequest ? JSON.stringify(record.pullRequest) : null,
  pullRequestMergeAction: record.pullRequestMergeAction ?? null,
});

export const decodeRecord = (row: WorkspaceSessionRow) =>
  Effect.try({
    try: () => {
      const mcpServerOverrides = parseSessionMcpServerOverrides(row.mcpServerOverrides);
      const baseRecord = {
        id: row.id,
        runtimeKind: row.runtimeKind,
        runtimeProfileId: row.runtimeProfileId,
        runnerId: row.runnerId,
        externalSessionId: row.externalSessionId,
        executionTarget: executionTargetOf(row),
        roleSnapshot:
          row.roleSnapshotId === null
            ? null
            : {
                id: row.roleSnapshotId,
                name: row.roleSnapshotName,
                systemPrompt: row.roleSnapshotSystemPrompt,
              },
        selectedModel:
          row.modelRuntimeKind === null
            ? null
            : {
                runtimeKind: row.modelRuntimeKind,
                runtimeProfileId: row.runtimeProfileId,
                providerId: row.modelProviderId,
                modelId: row.modelId,
                variant: row.modelVariant ?? undefined,
                profileId: row.modelProfileId ?? undefined,
                speed: row.modelSpeed ?? undefined,
              },
        generatedTitle: row.generatedTitle,
        manualTitle: row.manualTitle,
        targetBranch:
          row.targetBranch === null
            ? null
            : {
                branch: row.targetBranch,
                remote: row.targetRemote ?? undefined,
              },
        createdAt: row.createdAt,
        lastActivityAt: row.lastActivityAt ?? undefined,
        updatedAt: row.updatedAt,
        archivedAt: row.archivedAt,
        pullRequest:
          row.pullRequest === null
            ? undefined
            : pullRequestSchema.parse(JSON.parse(row.pullRequest)),
        pullRequestMergeAction: row.pullRequestMergeAction ?? undefined,
      };
      return workspaceSessionSchema.parse(
        mcpServerOverrides ? { ...baseRecord, mcpServerOverrides } : baseRecord,
      );
    },
    catch: (cause) =>
      new HostValidationError({
        message: `Stored workspace session ${row.id} in workspace ${row.workspaceId} is invalid.`,
        cause,
      }),
  });

export const decodeWorkspaceSessions = (
  session: HostDatabaseSession,
  workspaceId: string,
  rows: WorkspaceSessionRow[],
) =>
  Effect.gen(function* () {
    const groups = yield* readWorkspaceHandoffLinks(
      session,
      workspaceId,
      rows.map((row) => row.id),
    );
    return yield* Effect.forEach(rows, (row) =>
      decodeRecord(row).pipe(
        Effect.map((record) => {
          const entries = groups.get(row.id);
          return entries ? { ...record, handoff: { links: entries } } : record;
        }),
      ),
    );
  });

/** Reads the active saved chats of one workspace, the most recently updated first. */
export const readActiveWorkspaceSessions = (session: HostDatabaseSession, workspaceId: string) =>
  session.readTransaction("workspaceSessionStore.listActiveWithHandoffs", (read) =>
    Effect.gen(function* () {
      const rows = yield* read.execute(
        (database) =>
          database
            .select()
            .from(workspaceSessions)
            .where(
              and(
                workspaceSessionScope(workspaceId),
                isNull(workspaceSessions.archivedAt),
                ordinaryWorkspaceSession(workspaceId),
              ),
            )
            .orderBy(desc(workspaceSessions.updatedAt)),
        "workspaceSessionStore.listActive",
      );
      return yield* decodeWorkspaceSessions(read, workspaceId, rows);
    }),
  );

export const getRecord = (session: HostDatabaseSession, workspaceId: string, sessionId: string) =>
  session.readTransaction("workspaceSessionStore.getWithHandoffs", (read) =>
    Effect.gen(function* () {
      const rows = yield* read.execute(
        (database) =>
          database
            .select()
            .from(workspaceSessions)
            .where(workspaceSessionScope(workspaceId, sessionId))
            .limit(1),
        "workspaceSessionStore.get",
      );
      const row = rows[0];
      if (!row)
        return yield* new HostResourceError({
          resource: sessionId,
          operation: "workspaceSessionStore.get",
          message: `Workspace Session ${sessionId} does not exist in this Workspace.`,
        });
      const [record] = yield* decodeWorkspaceSessions(read, workspaceId, [row]);
      if (!record)
        return yield* new HostValidationError({
          message: "The workspace session could not be read.",
        });
      return record;
    }),
  );

export const readArchivedWorkspaceSessions = (session: HostDatabaseSession, workspaceId: string) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (database) =>
        database
          .select()
          .from(workspaceSessions)
          .where(
            and(
              workspaceSessionScope(workspaceId),
              isNotNull(workspaceSessions.archivedAt),
              ordinaryWorkspaceSession(workspaceId),
            ),
          )
          .orderBy(desc(workspaceSessions.archivedAt))
          .limit(WORKSPACE_SESSION_ARCHIVE_LIMIT),
      "workspaceSessionStore.listArchived",
    );
    return yield* decodeWorkspaceSessions(session, workspaceId, rows);
  });

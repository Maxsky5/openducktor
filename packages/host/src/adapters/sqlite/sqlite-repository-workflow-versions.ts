import {
  agentRoleDefinitionSchema,
  workflowVersionDocumentSchema,
  type AgentRoleDefinition,
} from "@openducktor/contracts";
import { nextVersionDocument } from "@openducktor/workflows";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { compileRepositoryWorkflowVersion } from "../../application/tasks/task-workflows";
import { HostValidationError, errorMessage } from "../../effect/host-errors";
import type {
  RepositoryWorkflowBundle,
  StampedTaskWorkflowAssignment,
  TaskWorkflowVersionCache,
  WorkflowVersionKey,
} from "../../ports/task-workflow-port";
import type { StoredWorkflowVersion } from "../../ports/workflow-library-store-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import { repositoryWorkflowVersions } from "./sqlite-workflow-library-schema";
import { readVersionRows } from "./sqlite-workflow-version-rows";

/** The version of a row is the latest version of its workflow. */
const isLatestRepositoryVersion = sql`${repositoryWorkflowVersions.version} = (select max("newer"."version") from "repository_workflow_versions" as "newer" where "newer"."workflow_id" = ${repositoryWorkflowVersions.workflowId})`;

/** The columns of a task workflow assignment. */
const ASSIGNMENT_COLUMNS = {
  workflowId: repositoryWorkflowVersions.workflowId,
  workflowVersion: repositoryWorkflowVersions.version,
  workflowPublishedAtMs: repositoryWorkflowVersions.publishedAtMs,
};
const rolesSchema = z.array(agentRoleDefinitionSchema);

export type StoredRepositoryWorkflowVersion = StoredWorkflowVersion & {
  readonly roles: readonly AgentRoleDefinition[];
};

const storedOf = (row: typeof repositoryWorkflowVersions.$inferSelect) =>
  Effect.try({
    try: (): StoredRepositoryWorkflowVersion => ({
      workflowId: row.workflowId,
      version: row.version,
      publishedAtMs: row.publishedAtMs,
      document: workflowVersionDocumentSchema.parse(JSON.parse(row.documentJson)),
      roles: rolesSchema.parse(JSON.parse(row.rolesJson)),
    }),
    catch: (cause) =>
      new HostValidationError({
        field: "repository_workflow_versions",
        message: `Stored repository workflow "${row.workflowId}" version ${row.version} is corrupt: ${errorMessage(cause)} Restore the host database from a backup.`,
        cause,
      }),
  });

/** Reads repository versions by key. A missing version fails, as a missing host version does. */
const readRepositoryVersions = (
  session: HostDatabaseSession,
  keys: readonly WorkflowVersionKey[],
) =>
  readVersionRows(
    session,
    repositoryWorkflowVersions,
    keys,
    "repositoryWorkflows.readVersions",
    ({ workflowId, version }) =>
      `Repository workflow "${workflowId}" version ${version} does not exist in the host database. Restore the host database from a backup.`,
  ).pipe(Effect.flatMap((rows) => Effect.forEach(rows, storedOf)));

/** Compiles the repository versions that the cache lacks, with the roles that each one bundles. */
export const loadRepositoryVersions = (
  session: HostDatabaseSession,
  cache: TaskWorkflowVersionCache,
  keys: readonly WorkflowVersionKey[],
) =>
  Effect.gen(function* () {
    if (keys.length === 0) return;
    const versions = yield* readRepositoryVersions(session, keys);
    for (const version of versions) {
      const key = { workflowId: version.workflowId, version: version.version };
      if (cache.cached(key)?.publishedAtMs === version.publishedAtMs) continue;
      const entry = yield* Effect.try({
        try: () => compileRepositoryWorkflowVersion(version, version.roles),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : new HostValidationError({ field: "workflow", message: String(cause), cause }),
      });
      cache.put(key, entry);
    }
  });

/** The latest stored version of each repository workflow, of one workspace or of every workspace. */
export const readLatestRepositoryVersions = (
  session: HostDatabaseSession,
  cache: TaskWorkflowVersionCache,
  workspaceId?: string,
) =>
  Effect.gen(function* () {
    const rows: StampedTaskWorkflowAssignment[] = yield* session.execute(
      (db) =>
        db
          .select(ASSIGNMENT_COLUMNS)
          .from(repositoryWorkflowVersions)
          .where(
            workspaceId === undefined
              ? isLatestRepositoryVersion
              : and(
                  eq(repositoryWorkflowVersions.workspaceId, workspaceId),
                  isLatestRepositoryVersion,
                ),
          ),
      "repositoryWorkflows.latestVersions",
    );
    yield* loadRepositoryVersions(session, cache, cache.missing(rows));
    return rows.map((row) => cache.forTask(row));
  });

/** Every stored repository version, of every workspace, by workflow ID and then oldest first. */
export const readAllRepositoryVersions = (
  session: HostDatabaseSession,
  cache: TaskWorkflowVersionCache,
) =>
  Effect.gen(function* () {
    const rows: StampedTaskWorkflowAssignment[] = yield* session.execute(
      (db) =>
        db
          .select(ASSIGNMENT_COLUMNS)
          .from(repositoryWorkflowVersions)
          .orderBy(repositoryWorkflowVersions.workflowId, repositoryWorkflowVersions.version),
      "repositoryWorkflows.allVersions",
    );
    yield* loadRepositoryVersions(session, cache, cache.missing(rows));
    return rows.map((row) => cache.forTask(row));
  });

/**
 * The compiled latest versions of the bundles when each one has the content of its bundle, else
 * null. The caller then admits the bundles in a write transaction.
 */
export const readCurrentRepositoryVersions = (
  session: HostDatabaseSession,
  cache: TaskWorkflowVersionCache,
  bundles: readonly RepositoryWorkflowBundle[],
) =>
  Effect.gen(function* () {
    const rows = yield* session.execute(
      (db) =>
        db
          .select({
            ...ASSIGNMENT_COLUMNS,
            contentDigest: repositoryWorkflowVersions.contentDigest,
          })
          .from(repositoryWorkflowVersions)
          .where(
            and(
              inArray(
                repositoryWorkflowVersions.workflowId,
                sqliteValues(bundles.map(({ workflowId }) => workflowId)),
              ),
              isLatestRepositoryVersion,
            ),
          ),
      "repositoryWorkflows.currentVersions",
    );
    const byId = new Map(rows.map((row) => [row.workflowId, row]));
    const assignments: StampedTaskWorkflowAssignment[] = [];
    for (const bundle of bundles) {
      const row = byId.get(bundle.workflowId);
      if (row?.contentDigest !== bundle.digest) return null;
      assignments.push(row);
    }
    yield* loadRepositoryVersions(session, cache, cache.missing(assignments));
    return assignments.map((assignment) => cache.forTask(assignment));
  });

/**
 * Stores the current content of a workflow file as a version, unless the latest stored version has
 * the same content. Call it in a write transaction, so two hosts cannot take one version number.
 */
export const admitRepositoryWorkflow = (
  session: HostDatabaseSession,
  cache: TaskWorkflowVersionCache,
  workspaceId: string,
  bundle: RepositoryWorkflowBundle,
  nowMs: number,
) =>
  Effect.gen(function* () {
    const [latest] = yield* session.execute(
      (db) =>
        db
          .select()
          .from(repositoryWorkflowVersions)
          .where(eq(repositoryWorkflowVersions.workflowId, bundle.workflowId))
          .orderBy(desc(repositoryWorkflowVersions.version))
          .limit(1),
      "repositoryWorkflows.admit.latest",
    );
    let key: WorkflowVersionKey;
    if (latest && latest.contentDigest === bundle.digest) {
      key = { workflowId: latest.workflowId, version: latest.version };
    } else {
      const previous = latest ? yield* storedOf(latest) : null;
      const version = (latest?.version ?? 0) + 1;
      const document = workflowVersionDocumentSchema.parse(
        nextVersionDocument(bundle.document, previous?.document.prompts ?? [], version),
      );
      yield* session.execute(
        (db) =>
          db.insert(repositoryWorkflowVersions).values({
            workflowId: bundle.workflowId,
            version,
            workspaceId,
            contentDigest: bundle.digest,
            publishedAtMs: nowMs,
            rolesJson: JSON.stringify(bundle.roles),
            documentJson: JSON.stringify(document),
          }),
        "repositoryWorkflows.admit.insert",
      );
      key = { workflowId: bundle.workflowId, version };
    }
    yield* loadRepositoryVersions(session, cache, [key]);
    return cache.forTask({ workflowId: key.workflowId, workflowVersion: key.version });
  });

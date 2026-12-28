import { and, eq, or } from "drizzle-orm";
import { Effect } from "effect";
import { HostResourceError } from "../../effect/host-errors";
import type { WorkflowVersionKey } from "../../ports/task-workflow-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { repositoryWorkflowVersions, workflowVersions } from "./sqlite-workflow-library-schema";

/** Each query names at most this many versions: SQLite limits the depth of an OR chain to 1000. */
const VERSION_BATCH = 100;

type VersionTable = typeof workflowVersions | typeof repositoryWorkflowVersions;

/**
 * Reads the rows of these versions in batches. A missing version fails with `missingMessage`,
 * which tells the user how to fix it.
 */
export const readVersionRows = <Table extends VersionTable>(
  session: HostDatabaseSession,
  table: Table,
  keys: readonly WorkflowVersionKey[],
  operation: string,
  missingMessage: (key: WorkflowVersionKey) => string,
) =>
  Effect.gen(function* () {
    const rows: Table["$inferSelect"][] = [];
    for (let start = 0; start < keys.length; start += VERSION_BATCH) {
      const batch = keys.slice(start, start + VERSION_BATCH);
      rows.push(
        ...(yield* session.execute(
          (db) =>
            db
              .select()
              .from(table)
              .where(
                or(
                  ...batch.map(({ workflowId, version }) =>
                    and(eq(table.workflowId, workflowId), eq(table.version, version)),
                  ),
                ),
              ),
          operation,
        )),
      );
    }
    const found = new Set(rows.map(({ workflowId, version }) => `${workflowId}@${version}`));
    const absent = keys.find(({ workflowId, version }) => !found.has(`${workflowId}@${version}`));
    if (absent)
      return yield* new HostResourceError({
        resource: "workflow",
        operation,
        message: missingMessage(absent),
        details: { workflowId: absent.workflowId, version: absent.version },
      });
    return rows;
  });

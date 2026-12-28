import { z } from "zod";
import { type RuntimeKind, runtimeKindSchema, subagentRunKeySchema } from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  type HostError,
  HostValidationError,
  isHostError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { SqliteDrizzleExecutor } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import type {
  AgentSessionTurnRecord,
  AgentSessionTurnSessionKey,
  AgentSessionTurnStorePort,
  TurnRelation,
} from "../../ports/agent-session-turn-store-port";
import { type AgentSessionTurnRow, agentSessionTurns } from "./sqlite-agent-session-turn-schema";
import type { hostDatabaseSchema } from "./sqlite-host-database-schema";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";

type HostDatabaseExecutor = SqliteDrizzleExecutor<typeof hostDatabaseSchema>;

const turnRelation = z
  .strictObject({
    runId: z.string().min(1).optional(),
    resultOf: z.array(subagentRunKeySchema).nonempty().optional(),
    terminal: z.enum(["succeeded", "failed", "cancelled"]).optional(),
  })
  .refine((value) => (value.runId || value.resultOf) && (!value.terminal || value.runId))
  .transform(({ runId, resultOf, terminal }): TurnRelation => ({
    ...(runId && { runId }),
    ...(resultOf && { resultOf }),
    ...(terminal && { terminal }),
  }));
const toIso = (milliseconds: number): string => new Date(milliseconds).toISOString();

const sessionTurns = (session: AgentSessionTurnSessionKey) =>
  and(
    eq(agentSessionTurns.runnerId, session.runnerId),
    eq(agentSessionTurns.runtimeKind, session.runtimeKind),
    eq(agentSessionTurns.externalSessionId, session.externalSessionId),
  );

const toModel = (row: AgentSessionTurnRow, runtimeKind: RuntimeKind) => {
  if (row.modelProviderId === null || row.modelId === null) return undefined;
  const model: AgentModelSelection = {
    runtimeKind,
    providerId: row.modelProviderId,
    modelId: row.modelId,
  };
  if (row.modelVariant !== null) model.variant = row.modelVariant;
  if (row.modelProfileId !== null) model.profileId = row.modelProfileId;
  if (row.modelSpeed !== null) model.speed = row.modelSpeed;
  return model;
};

const toRecord = (row: AgentSessionTurnRow): AgentSessionTurnRecord => {
  const runtimeKind = runtimeKindSchema.parse(row.runtimeKind);
  const model = toModel(row, runtimeKind);
  return {
    runnerId: row.runnerId,
    runtimeKind,
    externalSessionId: row.externalSessionId,
    userMessageId: row.userMessageId,
    userMessageHash: row.userMessageHash,
    ...(row.delegation !== null && { delegation: turnRelation.parse(row.delegation) }),
    startedAt: toIso(row.startedAt),
    ...(model && { model }),
    ...(row.completedAt !== null &&
      row.outcome !== null && {
        end: {
          completedAt: toIso(row.completedAt),
          outcome: row.outcome,
          ...(row.durationMs !== null && { durationMs: row.durationMs }),
          ...(row.finalMessageId !== null && { finalMessageId: row.finalMessageId }),
          ...(row.interruptionMessageId !== null &&
            row.interruptionMessage !== null && {
              interruption: {
                messageId: row.interruptionMessageId,
                message: row.interruptionMessage,
              },
            }),
        },
      }),
  };
};

/** Saves the turns of runtime sessions in the host database. */
export const createSqliteAgentSessionTurnStore = (
  database: Pick<SqliteHostDatabaseManager, "withHostDatabase">,
): AgentSessionTurnStorePort => {
  const query = <A>(
    operation: string,
    run: (db: HostDatabaseExecutor) => PromiseLike<A>,
  ): Effect.Effect<A, HostError> =>
    database
      .withHostDatabase(operation, (session) => session.execute(run, operation))
      .pipe(
        Effect.mapError((cause) =>
          isHostError(cause) ? cause : toHostOperationError(cause, operation),
        ),
      );

  return {
    recordTurnStart: (start) =>
      query("agentSessionTurns.recordTurnStart", (db) =>
        db
          .insert(agentSessionTurns)
          .values({
            runnerId: start.runnerId,
            runtimeKind: start.runtimeKind,
            externalSessionId: start.externalSessionId,
            userMessageId: start.userMessageId,
            workspaceId: start.workspaceId,
            userMessageHash: start.userMessageHash,
            startedAt: Date.parse(start.startedAt),
            modelProviderId: start.model?.providerId ?? null,
            modelId: start.model?.modelId ?? null,
            modelVariant: start.model?.variant ?? null,
            modelProfileId: start.model?.profileId ?? null,
            modelSpeed: start.model?.speed ?? null,
          })
          .onConflictDoNothing(),
      ).pipe(Effect.asVoid),
    recordTurnEnd: (turn, end) =>
      query("agentSessionTurns.recordTurnEnd", (db) =>
        db
          .update(agentSessionTurns)
          .set({
            completedAt: Date.parse(end.completedAt),
            outcome: end.outcome,
            durationMs: end.durationMs ?? null,
            finalMessageId: end.finalMessageId ?? null,
            interruptionMessageId: end.interruption?.messageId ?? null,
            interruptionMessage: end.interruption?.message ?? null,
          })
          .where(and(sessionTurns(turn), eq(agentSessionTurns.userMessageId, turn.userMessageId))),
      ).pipe(Effect.asVoid),
    relateTurn: (turn, relation) => {
      const operation = "agentSessionTurns.relate";
      const where = and(
        sessionTurns(turn),
        eq(agentSessionTurns.userMessageId, turn.userMessageId),
        eq(agentSessionTurns.workspaceId, turn.workspaceId),
      );
      return database
        .withHostDatabase(operation, (session) =>
          session.transaction(operation, (tx) =>
            Effect.gen(function* () {
              const [row] = yield* tx.execute(
                (db) =>
                  db
                    .select({ delegation: agentSessionTurns.delegation })
                    .from(agentSessionTurns)
                    .where(where),
                operation,
              );
              if (!row)
                return yield* new HostValidationError({
                  field: "userMessageId",
                  message:
                    "Cannot associate a subagent with a turn that the runtime did not record. Inspect the session history.",
                });
              const delegation = yield* Effect.try({
                try: () => {
                  const old = row.delegation === null ? {} : turnRelation.parse(row.delegation);
                  if (old.runId && relation.runId && old.runId !== relation.runId)
                    throw new Error("The turn already belongs to another run.");
                  if (old.terminal && relation.terminal && old.terminal !== relation.terminal)
                    throw new Error("The run already ended.");
                  const next = { ...old };
                  if (relation.runId !== undefined) next.runId = relation.runId;
                  if (relation.terminal !== undefined) next.terminal = relation.terminal;
                  if (relation.resultOf) {
                    const outcomes = new Map(
                      [...(old.resultOf ?? []), ...relation.resultOf].map((key) => [
                        JSON.stringify([key.subagentId, key.runId]),
                        key,
                      ]),
                    );
                    next.resultOf = [...outcomes.values()];
                  }
                  return turnRelation.parse(next);
                },
                catch: (cause) => toHostOperationError(cause, operation),
              });
              yield* tx.execute(
                (db) => db.update(agentSessionTurns).set({ delegation }).where(where),
                operation,
              );
            }),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            isHostError(cause) ? cause : toHostOperationError(cause, operation),
          ),
        );
    },
    listTurns: (session) =>
      query("agentSessionTurns.listTurns", (db) =>
        db
          .select()
          .from(agentSessionTurns)
          .where(sessionTurns(session))
          .orderBy(asc(agentSessionTurns.startedAt)),
      ).pipe(
        Effect.flatMap((rows) =>
          Effect.try({
            try: () => rows.map(toRecord),
            catch: (cause) => toHostOperationError(cause, "agentSessionTurns.listTurns"),
          }),
        ),
      ),
    listUnreportedSubagents: ({ runnerId, workspaceId }) =>
      query("agentSessionTurns.listUnreportedSubagents", (db) =>
        db
          .selectDistinct({
            runtimeKind: agentSessionTurns.runtimeKind,
            externalSessionId: agentSessionTurns.externalSessionId,
          })
          .from(agentSessionTurns)
          .where(
            and(
              eq(agentSessionTurns.workspaceId, workspaceId),
              eq(agentSessionTurns.runnerId, runnerId),
              sql`json_extract(${agentSessionTurns.delegation}, '$.runId') not in (
                select json_extract(result.value, '$.runId')
                from agent_session_turns as parent, json_each(parent.delegation, '$.resultOf') as result
                where parent.workspace_id = ${workspaceId}
              )`,
            ),
          ),
      ).pipe(
        Effect.map((rows) =>
          rows.map(({ runtimeKind, externalSessionId }) => ({
            runnerId,
            runtimeKind: runtimeKindSchema.parse(runtimeKind),
            externalSessionId,
          })),
        ),
      ),
  };
};

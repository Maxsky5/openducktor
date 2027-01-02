import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  isNoProjectWorkspace,
  NO_PROJECT_WORKSPACE_ID,
  runnerSecretSchema,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { and, eq, isNull, lte } from "drizzle-orm";
import { Clock, Effect, Redacted } from "effect";
import { runnerFailure } from "../../application/runners/runner-failure";
import { HOST_ERRORS, HostValidationError, keepOrWrap } from "../../effect/host-errors";
import { computerName } from "../../infrastructure/computer-name";
import type { RunnerAuthority, RunnerRegistrationPort } from "../../ports/runner-registration-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import {
  runners,
  runnerCredentials as credentials,
  runnerJournalCursors as cursors,
  runnerRegistrationTokens as tokens,
  workspaceRunners,
  workspaces,
} from "./sqlite-host-settings-schema";
import { previewRunnerRemoval, removeRunner } from "./sqlite-runner-removal";
import type { SqliteHostDatabaseProvider } from "./sqlite-task-repository-context";

/** The migration to runners cannot read the computer name, so it saves this name. */
const MIGRATED_RUNNER_NAME = "Embedded runner";

const invalidProof = () =>
  new HostValidationError({
    field: "authorization",
    message: "The runner proof is invalid, expired or revoked. Check registration in Settings.",
  });
const secret = () => randomBytes(32).toString("base64url");
const digest = (value: string) =>
  createHash("sha256").update(Buffer.from(value, "base64url")).digest("hex");
const proof = (value: string) =>
  runnerSecretSchema.safeParse(value).success &&
  Buffer.from(value, "base64url").toString("base64url") === value
    ? Effect.succeed(digest(value))
    : Effect.fail(invalidProof());

const authorize = (
  session: HostDatabaseSession,
  authority: RunnerAuthority,
  workspaceId?: string,
) =>
  Effect.gen(function* () {
    const { runnerId } = authority;
    const [runner] = yield* session.execute(
      (db) =>
        db
          .select({
            kind: runners.kind,
            revokedAtMs: runners.revokedAtMs,
            credentialHash: credentials.credentialHash,
            binding: workspaceRunners.workspaceId,
          })
          .from(runners)
          .leftJoin(credentials, eq(credentials.runnerId, runners.runnerId))
          .leftJoin(
            workspaceRunners,
            and(
              eq(workspaceRunners.runnerId, runners.runnerId),
              eq(workspaceRunners.workspaceId, workspaceId ?? ""),
            ),
          )
          .where(eq(runners.runnerId, runnerId)),
      "runner.authorize",
    );
    if (!runner) return yield* runnerFailure(runnerId, "runner_unknown");
    const admittedHash = authority.kind === "remote" ? Redacted.value(authority.proof) : null;
    if (
      runner.revokedAtMs !== null ||
      authority.kind !== runner.kind ||
      admittedHash !== runner.credentialHash
    )
      return yield* runnerFailure(runnerId, "runner_revoked");
    // Each registered runner can hold session folders, so No project has no saved binding.
    if (workspaceId !== undefined && !isNoProjectWorkspace(workspaceId) && runner.binding === null)
      return yield* runnerFailure(runnerId, "checkout_missing");
  });

/** The bindings of No project after its first use: each runner that is not revoked. */
const noProjectBindings = (
  session: HostDatabaseSession,
  { workspaceId, runnerId }: Partial<RunnerWorkspaceRef>,
) =>
  workspaceId !== undefined && !isNoProjectWorkspace(workspaceId)
    ? Effect.succeed([])
    : session.execute(
        (db) =>
          db
            .select({ workspaceId: workspaces.workspaceId, runnerId: runners.runnerId })
            .from(runners)
            .innerJoin(workspaces, eq(workspaces.workspaceId, NO_PROJECT_WORKSPACE_ID))
            .where(
              and(
                isNull(runners.revokedAtMs),
                runnerId === undefined ? undefined : eq(runners.runnerId, runnerId),
              ),
            )
            .orderBy(runners.runnerId),
        "runner.listNoProjectBindings",
      );

const registration = (session: HostDatabaseSession, runnerId: string) =>
  session
    .execute((db) => db.select().from(runners).where(eq(runners.runnerId, runnerId)), "runner.read")
    .pipe(Effect.map(([row]) => row));

const tokenTime = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* session.execute(
      (db) => db.delete(tokens).where(lte(tokens.expiresAtMs, now)),
      "runner.expireTokens",
    );
    return now;
  });

export const createSqliteRunnerRegistrations = (
  database: SqliteHostDatabaseProvider,
): RunnerRegistrationPort => {
  const narrow = keepOrWrap(HOST_ERRORS);
  const read = <A, E extends Error>(
    name: string,
    use: (session: HostDatabaseSession) => Effect.Effect<A, E>,
  ) => database(name, use).pipe(Effect.mapError((error) => narrow(name, error)));
  const write = <A, E extends Error>(
    name: string,
    use: (session: HostDatabaseSession) => Effect.Effect<A, E>,
  ) => read(name, (session) => session.transaction(name, use));
  return {
    list: () =>
      read("runner.list", (session) =>
        session.execute(
          (db) =>
            db.select().from(runners).orderBy(runners.kind, runners.displayName, runners.runnerId),
          "runner.list",
        ),
      ),
    listBindings: (scope = {}) =>
      read("runner.listBindings", (session) =>
        Effect.gen(function* () {
          const { workspaceId, runnerId } = scope;
          const saved = yield* session.execute(
            (db) =>
              db
                .select()
                .from(workspaceRunners)
                .where(
                  and(
                    workspaceId === undefined
                      ? undefined
                      : eq(workspaceRunners.workspaceId, workspaceId),
                    runnerId === undefined ? undefined : eq(workspaceRunners.runnerId, runnerId),
                  ),
                )
                .orderBy(workspaceRunners.workspaceId, workspaceRunners.runnerId),
            "runner.listBindings",
          );
          return [...saved, ...(yield* noProjectBindings(session, scope))];
        }),
      ),
    authorize: (authority, workspaceId) =>
      read("runner.authorize", (session) => authorize(session, authority, workspaceId)),
    describe: (authority, metadata) =>
      write("runner.describe", (session) =>
        Effect.gen(function* () {
          const { runnerId } = authority;
          if (authority.kind === "embedded") {
            const [embedded] = yield* session.execute(
              (db) => db.select().from(runners).where(eq(runners.kind, "embedded")),
              "runner.embedded",
            );
            if (embedded && embedded.runnerId !== runnerId)
              return yield* new HostValidationError({
                field: "runnerId",
                message:
                  "This host belongs to another embedded runner. Restore its original runner.sqlite.",
              });
            const displayName = computerName("This computer");
            if (!embedded)
              yield* session.execute(
                (db) => db.insert(runners).values({ runnerId, kind: "embedded", displayName }),
                "runner.embed",
              );
            else if (embedded.displayName === MIGRATED_RUNNER_NAME)
              yield* session.execute(
                (db) =>
                  db.update(runners).set({ displayName }).where(eq(runners.runnerId, runnerId)),
                "runner.nameComputer",
              );
          }
          yield* authorize(session, authority);
          yield* session.execute(
            (db) => db.update(runners).set(metadata).where(eq(runners.runnerId, runnerId)),
            "runner.describe",
          );
        }),
      ),
    rename: (runnerId, displayName) =>
      write("runner.rename", (session) =>
        Effect.gen(function* () {
          const [updated] = yield* session.execute(
            (db) =>
              db
                .update(runners)
                .set({ displayName })
                .where(eq(runners.runnerId, runnerId))
                .returning(),
            "runner.rename",
          );
          if (!updated) return yield* runnerFailure(runnerId, "runner_unknown");
        }),
      ),
    revoke: (runnerId) =>
      write("runner.revoke", (session) =>
        Effect.gen(function* () {
          const revokedAtMs = yield* Clock.currentTimeMillis;
          const [updated] = yield* session.execute(
            (db) =>
              db
                .update(runners)
                .set({ revokedAtMs })
                .where(
                  and(
                    eq(runners.runnerId, runnerId),
                    eq(runners.kind, "remote"),
                    isNull(runners.revokedAtMs),
                  ),
                )
                .returning(),
            "runner.revoke",
          );
          if (!updated)
            return yield* new HostValidationError({
              field: "targetRunnerId",
              message: "Select a registered remote runner to revoke.",
            });
          yield* session.execute(
            (db) => db.delete(credentials).where(eq(credentials.runnerId, runnerId)),
            "runner.dropCredential",
          );
        }),
      ),
    previewForget: (runnerId) =>
      read("runner.previewForget", (session) =>
        session.readTransaction("runner.previewForget", (tx) => previewRunnerRemoval(tx, runnerId)),
      ),
    forget: (runnerId) => write("runner.forget", (session) => removeRunner(session, runnerId)),
    issueToken: (serverUrl, targetRunnerId) =>
      write("runner.issueToken", (session) =>
        Effect.gen(function* () {
          const createdAtMs = yield* tokenTime(session);
          if (targetRunnerId) {
            const runner = yield* registration(session, targetRunnerId);
            if (!runner || runner.kind !== "remote" || runner.revokedAtMs === null)
              return yield* new HostValidationError({
                field: "targetRunnerId",
                message: "Recovery tokens require a revoked remote runner.",
              });
          }
          const tokenId = randomUUID();
          const token = secret();
          const expiresAtMs = createdAtMs + 900000;
          yield* session.execute(
            (db) =>
              db.insert(tokens).values({
                tokenId,
                tokenHash: digest(token),
                targetRunnerId,
                createdAtMs,
                expiresAtMs,
              }),
            "runner.issueToken",
          );
          return { serverUrl, tokenId, token, expiresAtMs };
        }),
      ),
    listTokens: () =>
      write("runner.listTokens", (session) =>
        Effect.gen(function* () {
          yield* tokenTime(session);
          return yield* session.execute(
            (db) =>
              db
                .select({
                  tokenId: tokens.tokenId,
                  targetRunnerId: tokens.targetRunnerId,
                  expiresAtMs: tokens.expiresAtMs,
                })
                .from(tokens)
                .orderBy(tokens.expiresAtMs),
            "runner.listTokens",
          );
        }),
      ),
    revokeToken: (tokenId) =>
      write("runner.revokeToken", (session) =>
        Effect.gen(function* () {
          const [removed] = yield* session.execute(
            (db) =>
              db
                .delete(tokens)
                .where(eq(tokens.tokenId, tokenId))
                .returning({ tokenId: tokens.tokenId }),
            "runner.revokeToken",
          );
          if (!removed)
            return yield* new HostValidationError({
              field: "tokenId",
              message: "This registration token is no longer available. Reload the token list.",
            });
        }),
      ),
    redeem: (token, { runnerId, serverId, displayName, platform, appVersion, journalCursor }) =>
      write("runner.redeem", (session) =>
        Effect.gen(function* () {
          const tokenHash = yield* proof(token);
          const issuedAtMs = yield* tokenTime(session);
          const [match] = yield* session.execute(
            (db) =>
              db
                .select({ target: tokens.targetRunnerId })
                .from(tokens)
                .where(eq(tokens.tokenHash, tokenHash)),
            "runner.matchToken",
          );
          if (!match || (match.target && match.target !== runnerId)) return yield* invalidProof();
          const existing = yield* registration(session, runnerId);
          if (match.target) {
            if (!existing || existing.kind !== "remote" || existing.revokedAtMs === null)
              return yield* invalidProof();
            yield* session.execute(
              (db) =>
                db
                  .update(runners)
                  .set({ platform, appVersion, revokedAtMs: null })
                  .where(eq(runners.runnerId, runnerId)),
              "runner.restore",
            );
            yield* session.execute(
              (db) => db.delete(tokens).where(eq(tokens.targetRunnerId, runnerId)),
              "runner.cancelRecovery",
            );
          } else {
            if (existing)
              return yield* new HostValidationError({
                field: "runnerId",
                message:
                  "This runner ID is already registered. Revoke the original registration and issue a recovery token for that ID.",
              });
            yield* session.execute(
              (db) =>
                db
                  .insert(runners)
                  .values({ runnerId, kind: "remote", displayName, platform, appVersion }),
              "runner.create",
            );
            // A forgotten machine returns with its journal. Its earlier facts name removed sessions.
            if (journalCursor)
              yield* session.execute(
                (db) => db.insert(cursors).values({ runnerId, appliedCursor: journalCursor }),
                "runner.startJournal",
              );
            yield* session.execute(
              (db) => db.delete(tokens).where(eq(tokens.tokenHash, tokenHash)),
              "runner.consumeToken",
            );
          }
          const credential = secret();
          yield* session.execute(
            (db) =>
              db
                .insert(credentials)
                .values({ runnerId, credentialHash: digest(credential), issuedAtMs }),
            "runner.issueCredential",
          );
          return { serverId, runnerId, credential };
        }),
      ),
    authenticate: (credential) =>
      read("runner.authenticate", (session) =>
        Effect.gen(function* () {
          const credentialHash = yield* proof(credential);
          const [match] = yield* session.execute(
            (db) =>
              db
                .select({ runnerId: credentials.runnerId, displayName: runners.displayName })
                .from(credentials)
                .innerJoin(runners, eq(runners.runnerId, credentials.runnerId))
                .where(
                  and(
                    eq(credentials.credentialHash, credentialHash),
                    eq(runners.kind, "remote"),
                    isNull(runners.revokedAtMs),
                  ),
                ),
            "runner.authenticate",
          );
          if (!match) return yield* invalidProof();
          return { ...match, kind: "remote" as const, proof: Redacted.make(credentialHash) };
        }),
      ),
  };
};

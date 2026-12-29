import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { RunnerBinding } from "../../../ports/runner-connector-port";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import { runnerBinding, type RunnerStoreSession } from "./sqlite-runner-store-schema";

const read = (session: RunnerStoreSession) =>
  session
    .execute(
      (db) =>
        db
          .select({
            serverId: runnerBinding.serverId,
            serverUrl: runnerBinding.serverUrl,
            allowHttp: runnerBinding.allowHttp,
          })
          .from(runnerBinding),
      "runner.readBinding",
    )
    .pipe(Effect.map((rows) => rows[0]));
export const bindingMismatch = () =>
  new HostValidationError({
    field: "server",
    message:
      "This runner already belongs to another server or endpoint. Restore the original server and URL or select a different runner profile.",
  });

export const createRunnerBindings = (store: SqliteRunnerStoreManager) => ({
  read: () => store.withRunnerStore("runner.readBinding", read),
  bind: (binding: RunnerBinding) =>
    store.withRunnerStore("runner.bind", (session) =>
      session.transaction("runner.bind", (transaction) =>
        Effect.gen(function* () {
          yield* transaction.execute(
            (db) =>
              db
                .insert(runnerBinding)
                .values({ singletonId: 1, ...binding })
                .onConflictDoNothing(),
            "runner.bind",
          );
          const current = yield* read(transaction);
          if (
            !current ||
            current.serverId !== binding.serverId ||
            current.serverUrl !== binding.serverUrl ||
            current.allowHttp !== binding.allowHttp
          )
            return yield* bindingMismatch();
        }),
      ),
    ),
});

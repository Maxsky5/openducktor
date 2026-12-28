import { computerName } from "../../../infrastructure/computer-name";
import { runnerSecretSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  bindingMismatch,
  createRunnerBindings,
} from "../../../adapters/sqlite/runner-store/sqlite-runner-binding";
import { createSqliteJournalStore } from "../../../adapters/sqlite/runner-store/sqlite-journal-store";
import type { SqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { HostValidationError, HostOperationError } from "../../../effect/host-errors";
import { createOperationGuard } from "../../../infrastructure/local-ipc/operation-guard";
import type { RunnerConnectorPort } from "../../../ports/runner-connector-port";
import { openRunnerCredentials } from "./runner-credentials";

export type RunnerRegistrationOptions = {
  server?: string | undefined;
  token?: string | undefined;
  allowHttp?: boolean | undefined;
  secretKeyFile?: string | undefined;
  openPersistence?: typeof import("../../../infrastructure/security/os-secure-store").openOsSecurePersistence;
};

/** The one-time token exchange is never part of reconnect. */
export const openRunnerRegistration = (
  root: string,
  store: SqliteRunnerStoreManager,
  appVersion: string,
  connector: RunnerConnectorPort,
  options: RunnerRegistrationOptions,
) =>
  Effect.gen(function* () {
    const runnerId = yield* store.runnerId();
    if (!(yield* createOperationGuard(root)(["standalone", runnerId])))
      return yield* new HostOperationError({
        operation: "runner.start",
        message:
          "This runner profile is already running. Stop it first or select a different profile.",
      });
    const bindings = createRunnerBindings(store);
    const saved = yield* bindings.read();
    const { server, token, secretKeyFile } = options;
    const url = server ?? saved?.serverUrl;
    if (
      !url ||
      (!saved && !token) ||
      (token !== undefined && (!server || !runnerSecretSchema.safeParse(token).success))
    )
      return yield* new HostValidationError({
        field: "token",
        message:
          "In Settings, open Runners and select Connect runner. Run the command and paste the token at the prompt. To reconnect, start the original profile without a token.",
      });
    const endpoint = yield* connector.endpoint(
      url,
      options.allowHttp === true || (saved?.allowHttp === true && saved.serverUrl === url),
    );
    if (saved && (saved.serverUrl !== endpoint.serverUrl || saved.allowHttp !== endpoint.allowHttp))
      return yield* bindingMismatch();
    const serverId = saved?.serverId ?? (yield* connector.discover(endpoint));
    if (saved && token && (yield* connector.discover(endpoint)) !== serverId)
      return yield* bindingMismatch();
    const binding = { ...endpoint, serverId };
    const credentials = yield* openRunnerCredentials(
      root,
      store,
      serverId,
      secretKeyFile,
      options.openPersistence,
    );
    if (token) {
      yield* credentials.checkAccess();
      const registration = {
        runnerId,
        serverId,
        displayName: computerName("Remote runner"),
        platform: process.platform,
        appVersion,
        journalCursor: yield* createSqliteJournalStore(store).lastCursor(),
      };
      const issued = yield* connector.redeem(endpoint, token, registration).pipe(
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: "runner.register",
              message: `${error.message} Check runner ${runnerId} in Settings before trying again. If it was registered, revoke its access and select Reconnect for the same ID.`,
            }),
        ),
      );
      yield* bindings.bind(binding).pipe(
        Effect.andThen(credentials.save(issued.credential)),
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: "runner.saveRegistration",
              cause: error,
              message: `Registration reached the server for runner ${runnerId}. ${error.message} Revoke this ID and select Reconnect. Use the original runner profile.`,
            }),
        ),
      );
    }
    const credential = yield* credentials.load();
    return { runnerId, binding, credential, headless: credentials.headless };
  });

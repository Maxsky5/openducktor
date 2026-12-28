import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect, Redacted } from "effect";
import { createRunnerRegistry } from "../application/runners/runner-registry";
import type { RunnerConnection } from "../ports/runner-registry-port";
import { TEST_RUNNER_ID } from "./runner-id";
import { unexpectedEffectCall, unexpectedSyncCall } from "./service-test-doubles";

/** Real registry and link lifetimes for tests that supply live sessions in memory. */
export const createTestRunnerRegistry = (bindings: RunnerWorkspaceRef[]) => {
  const registrations = [...new Set(bindings.map(({ runnerId }) => runnerId))].map((runnerId) => ({
    runnerId,
    kind: runnerId === TEST_RUNNER_ID ? ("embedded" as const) : ("remote" as const),
    displayName: runnerId,
    appVersion: "1.0.0",
    platform: "linux",
    revokedAtMs: null,
  }));
  const unused = unexpectedEffectCall("registry", "registration change");
  const runners = createRunnerRegistry({
    serverId: crypto.randomUUID(),
    hostInstanceId: "test",
    publish: () => {},
    notify: () => Effect.void,
    store: {
      list: () => Effect.succeed(registrations),
      listBindings: ({ workspaceId, runnerId } = {}) =>
        Effect.succeed(
          bindings.filter(
            (row) =>
              (workspaceId === undefined || row.workspaceId === workspaceId) &&
              (runnerId === undefined || row.runnerId === runnerId),
          ),
        ),
      describe: () => Effect.void,
      authorize: () => Effect.void,
      authenticate: unused,
      redeem: unused,
      rename: unused,
      revoke: unused,
      issueToken: unused,
      listTokens: unused,
      revokeToken: unused,
    },
  });
  for (const { runnerId, kind, appVersion, platform } of registrations) {
    const connection: RunnerConnection = {
      authority:
        kind === "embedded" ? { runnerId, kind } : { runnerId, kind, proof: Redacted.make("test") },
      instanceId: crypto.randomUUID(),
      capabilities: [],
      link: {
        runner: {
          runnerId,
          invoke: unexpectedEffectCall("runner", "invoke"),
          readError: () => unexpectedSyncCall("runner", "readError"),
        },
        relayCommand: unexpectedEffectCall("runner", "relayCommand"),
        exchange: unexpectedEffectCall("runner", "exchange"),
        awaitJournalApplied: unexpectedEffectCall("runner", "awaitJournalApplied"),
      },
      close: () => {},
    };
    Effect.runSync(runners.attach(connection, { appVersion, platform }));
    Effect.runSync(runners.setStatus(connection, "online"));
  }
  return runners;
};

import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { createRunnerRegistry } from "../application/runners/runner-registry";
import type { RunnerRegistrationPort } from "../ports/runner-registration-port";
import { TEST_RUNNER_ID } from "./runner-id";
import { unexpectedEffectCall } from "./service-test-doubles";
import { createTestRunnerConnection } from "./test-runner";

/** Real registry and link lifetimes for tests that supply live sessions in memory. */
export const createTestRunnerRegistry = (
  bindings: RunnerWorkspaceRef[],
  authorize: RunnerRegistrationPort["authorize"] = () => Effect.void,
  describeRunner?: (runnerId: string) => {
    displayName?: string;
    kind?: "embedded" | "remote";
  },
) => {
  const registrations = [...new Set(bindings.map(({ runnerId }) => runnerId))].map((runnerId) => {
    const details = describeRunner?.(runnerId);
    return {
      runnerId,
      kind:
        details?.kind ??
        (runnerId === TEST_RUNNER_ID ? ("embedded" as const) : ("remote" as const)),
      displayName: details?.displayName ?? runnerId,
      appVersion: "1.0.0",
      platform: "linux",
      revokedAtMs: null,
    };
  });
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
      authorize,
      authenticate: unused,
      redeem: unused,
      rename: unused,
      revoke: unused,
      issueToken: unused,
      listTokens: unused,
      revokeToken: unused,
    },
  });
  for (const { runnerId, appVersion, platform } of registrations) {
    const connection = createTestRunnerConnection(runnerId);
    Effect.runSync(runners.attach(connection, { appVersion, platform }));
    Effect.runSync(runners.setStatus(connection, "online"));
  }
  return runners;
};

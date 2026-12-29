import type { HostCommandInputRecord } from "@openducktor/contracts";
import { RUNNER_DURABLE_JOURNAL } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { runnerFailure } from "../../../application/runners/runner-failure";
import type { RunnerConnection, RunnerRegistryPort } from "../../../ports/runner-registry-port";
import { referencesOtherRunner, resourceScope } from "./resource-scope";

/** Reverse requests, events and journal facts must all belong to this connection. */
export const createRunnerInputScope = (
  connection: RunnerConnection,
  registry: Pick<RunnerRegistryPort, "listBindings" | "check" | "checkEvent" | "isCurrent">,
) => {
  const { runnerId } = connection.authority;
  const boundWorkspaces = () =>
    registry
      .listBindings({ runnerId })
      .pipe(Effect.map((bindings) => new Set(bindings.map((row) => row.workspaceId))));
  const authorizeWith = (check: RunnerRegistryPort["check"]) => (input: HostCommandInputRecord) =>
    Effect.gen(function* () {
      const scope = resourceScope(input);
      if (referencesOtherRunner(scope.runnerIds, runnerId))
        return yield* runnerFailure(runnerId, "runner_mismatch");
      if (scope.workspaceIds.size === 0) yield* check(connection);
      for (const workspaceId of scope.workspaceIds) yield* check(connection, workspaceId);
    });
  return {
    connection,
    authorize: authorizeWith(registry.check),
    authorizeEvent: authorizeWith(registry.checkEvent),
    boundWorkspaces,
    journaled: connection.capabilities.includes(RUNNER_DURABLE_JOURNAL),
    isCurrent: () => registry.isCurrent(connection),
  };
};

export type RunnerInputScope = ReturnType<typeof createRunnerInputScope>;

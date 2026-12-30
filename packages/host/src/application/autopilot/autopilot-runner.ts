import {
  CurrentLaunchPosition,
  type LaunchPosition,
} from "../agent-sessions/agent-message-queue-admission";
import type { Scope } from "effect";
import type { RunnersListResult } from "@openducktor/contracts";
import { RUNNER_DURABLE_JOURNAL, RUNNER_PLACEMENT } from "@openducktor/contracts/runner-link";
import { runnerCandidates } from "@openducktor/core";
import { Deferred, Effect } from "effect";
import {
  HostValidationError,
  toHostOperationError,
  type HostError,
} from "../../effect/host-errors";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { withRunner } from "../../ports/runner-registry-port";
import type { WorkflowLaunchService } from "../agent-sessions/workflow-launch-types";
import type { RunnerRegistry } from "../runners/runner-registry";
import { runnerFailure } from "../runners/runner-failure";

type Selection = { workspaceId: string; taskId: string; status: string };
export type AutopilotRunner = (
  selection: Selection,
  wait: boolean,
) => Effect.Effect<string, HostError>;

const manual = (message: string) => new HostValidationError({ field: "runnerId", message });

/** Starts a workflow step on its runner, which must recover the start after a lost link. */
export const createAutopilotLaunch = (
  registry: Pick<RunnerRegistry["registry"], "resolve">,
  launches: Pick<WorkflowLaunchService, "launch">,
  hold?: (request: {
    runnerId: string;
    taskId: string;
    workspaceId: string;
  }) => Effect.Effect<
    { runnerId: string; position: LaunchPosition | undefined },
    HostError,
    Scope.Scope
  >,
): Pick<WorkflowLaunchService, "launch"> => ({
  launch: (original) =>
    Effect.scoped(
      Effect.gen(function* () {
        const reserved = hold ? yield* hold(original) : undefined;
        const request = reserved ? { ...original, runnerId: reserved.runnerId } : original;
        const work = launches.launch(request);
        return yield* registry
          .resolve(request, RUNNER_DURABLE_JOURNAL)
          .pipe(
            Effect.flatMap((connection) =>
              connection.capabilities.includes(RUNNER_PLACEMENT)
                ? withRunner(
                    connection,
                    reserved?.position
                      ? Effect.provideService(work, CurrentLaunchPosition, reserved.position)
                      : work,
                  )
                : Effect.fail(runnerFailure(request.runnerId, "function_unavailable")),
            ),
          );
      }),
    ),
});

export const createAutopilotRunner =
  (
    {
      registry,
      subscribe,
    }: Pick<RunnerRegistry, "subscribe"> & {
      registry: Pick<RunnerRegistry["registry"], "list" | "listBindings">;
    },
    tasks: Pick<TaskStorePort, "findTask">,
    config: Pick<SettingsConfigPort, "readRepoConfig">,
  ): AutopilotRunner =>
  (selection, wait) =>
    Effect.gen(function* () {
      const { workspaceId } = selection;
      const task = yield* tasks
        .findTask(selection)
        .pipe(Effect.mapError((error) => toHostOperationError(error, "autopilot.task")));
      const workspace = yield* config.readRepoConfig(workspaceId);
      if (
        !workspace ||
        workspace.closed ||
        workspace.removal ||
        !task ||
        task.status !== selection.status
      )
        return yield* manual("The workspace or task changed before the automatic start.");
      if (task.pendingRunnerId)
        return yield* manual(
          "A start is already pending on the task runner. Check that start before launching again.",
        );
      const bindings = yield* registry.listBindings({ workspaceId });
      let runnerId = task.runnerId;
      if (runnerId && !bindings.some((row) => row.runnerId === runnerId))
        return yield* runnerFailure(runnerId, "checkout_missing");
      const ready = yield* Deferred.make<string, HostError>();
      const fail = (error: HostError) => Deferred.doneUnsafe(ready, Effect.fail(error));
      const check = (list: RunnersListResult) => {
        if (!runnerId) {
          const candidates = runnerCandidates(list.runners, bindings);
          if (candidates.length !== 1) {
            fail(
              manual(
                "Select a checkout and start this task manually. Autopilot needs exactly one checkout for an unassigned task.",
              ),
            );
            return;
          }
          // Keep the selected owner while this start waits for it to come online.
          runnerId = candidates[0]!.runnerId;
        }
        const row = list.runners.find((row) => row.runnerId === runnerId);
        if (!row || row.status === "revoked")
          fail(runnerFailure(runnerId, row ? "runner_revoked" : "runner_unknown"));
        else if (row.status === "online") Deferred.doneUnsafe(ready, Effect.succeed(runnerId));
        else if (!wait)
          fail(
            runnerFailure(
              runnerId,
              row.status === "offline" ? "runner_offline" : "runner_recovering",
            ),
          );
      };
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => subscribe(check)),
        () =>
          registry.list().pipe(
            Effect.tap((list) => Effect.sync(() => check(list))),
            Effect.andThen(Deferred.await(ready)),
          ),
        (stop) => Effect.sync(stop),
      );
    });

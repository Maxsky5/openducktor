import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { missingEffortProblem, type subagentModelSelection } from "@openducktor/core";
import { Effect } from "effect";
import type { HostValidationError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import { invalidSubagent } from "./subagent-runs";

export type RequireSubagentEffort = (
  parent: AgentSessionLiveRef,
  model: ReturnType<typeof subagentModelSelection>,
) => Effect.Effect<void, HostValidationError>;

/**
 * Rejects a launch without an effort before a run exists, so a mistake leaves no failed subagent.
 * A catalog read can start a runtime process, so a launch that names its effort skips the read. The
 * activation then checks the exact model and effort.
 */
export const createSubagentEffortCheck =
  (queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">): RequireSubagentEffort =>
  (parent, model) =>
    Effect.gen(function* () {
      if (model.variant !== undefined) return;
      const { runtimeKind, runtimeProfileId } = model;
      const { models } = yield* queries
        .loadRuntimeCatalog({
          runnerId: parent.runnerId,
          workspaceId: parent.workspaceId,
          workingDirectory: parent.workingDirectory,
          forSubagent: true,
          runtimeKind,
          runtimeProfileId,
        })
        .pipe(
          Effect.mapError(() =>
            invalidSubagent(
              `Cannot read the efforts of “${model.modelId}”. Check its profile in Settings > Agent runtimes, then try again.`,
            ),
          ),
        );
      if (models?.status !== "available")
        return yield* invalidSubagent(
          `Cannot read the efforts of “${model.modelId}”. Check its profile in Settings > Agent runtimes, then try again.`,
        );
      const problem = missingEffortProblem(models.catalog, model);
      if (problem) return yield* invalidSubagent(problem);
    });

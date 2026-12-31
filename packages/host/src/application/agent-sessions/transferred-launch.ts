import {
  type AgentSessionModelSelection,
  type AgentModelCatalog,
  type TransferModel,
  type RunnerWorkspaceRef,
  type RuntimeKind,
  type TransferReview,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import { exactModelProblem, isSelectableCatalogProfileId } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";

export type LaunchTransfer = {
  workingDirectory: string;
  choices: TransferReview["choices"];
};

export function transferredProfile(transfer: LaunchTransfer, kind: RuntimeKind, profile?: string) {
  const source = resolveRuntimeProfileId(kind, profile);
  const target = transfer.choices.find(
    (c) => c.kind === kind && c.sourceProfileId === source,
  )?.selectedId;
  return target
    ? Effect.succeed(target)
    : Effect.fail(
        new HostValidationError({
          message: `No destination profile was selected for ${kind} profile "${source}". Choose a profile and start again.`,
        }),
      );
}

export function transferModelProblem(
  catalog: AgentModelCatalog,
  profile: string,
  model: TransferModel,
  agent: string | null | undefined,
  child: boolean,
): string | null {
  const problem = exactModelProblem({ name: profile }, catalog, model);
  if (problem || !agent || catalog.profiles === undefined) return problem;
  const available = child
    ? catalog.profiles.some((p) => !p.hidden && (p.id ?? p.name) === agent)
    : isSelectableCatalogProfileId(catalog, agent);
  return available ? null : `Choose an available agent instead of "${agent}".`;
}

export function requireTransferredModel(
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">,
  scope: RunnerWorkspaceRef,
  transfer: LaunchTransfer,
  selection: AgentSessionModelSelection,
) {
  return Effect.gen(function* () {
    const { runtimeKind, runtimeProfileId, providerId, modelId, profileId } = selection;
    const profile = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
    const invalid = (reason: string) =>
      new HostValidationError({
        field: "model",
        message: `Cannot start ${providerId}/${modelId} on profile "${profile}". ${reason}`,
      });
    const { models } = yield* queries
      .loadRuntimeCatalog({
        workspaceId: scope.workspaceId,
        runnerId: scope.runnerId,
        runtimeKind,
        runtimeProfileId: profile,
        workingDirectory: transfer.workingDirectory,
        modelsOnly: true,
      })
      .pipe(Effect.mapError((cause) => invalid(cause.message)));
    if (models?.status !== "available")
      return yield* invalid(models?.message ?? "Check the runtime and reload its model catalog.");
    const problem = transferModelProblem(models.catalog, profile, selection, profileId, false);
    if (problem) return yield* invalid(problem);
  });
}

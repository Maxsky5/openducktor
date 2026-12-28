import type {
  RUNTIME_PROFILE_OPERATIONS,
  USAGE_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { createRunnerRuntimeProfileSettings } from "../../../application/runtimes/runtime-profile-settings";
import type { UsageReportService } from "../../../application/usage/usage-report-service";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import { toPublicUsageSource, type UsageIndexPort } from "../../../ports/usage-index-port";

/**
 * Runs the runtime profile and Usage operations of the server on the runner. The secrets of a
 * profile never leave the runner: a plan has none.
 */
export const createRuntimeSettingsOperationHandlers = (
  profiles: ReturnType<typeof createRunnerRuntimeProfileSettings>,
  usageIndex: Pick<UsageIndexPort, "resolveSources">,
  usageReport: Pick<UsageReportService, "syncCommittedProfiles" | "read">,
  identifyHistories: OperationHandlers<typeof USAGE_OPERATIONS>["usage.histories"],
  /** True when the commit is still the latest runtime profile commit of the server. */
  isLatestCommit: (commitSeq: number) => Effect.Effect<boolean, HostOperationErrorAggregate>,
): OperationHandlers<typeof RUNTIME_PROFILE_OPERATIONS & typeof USAGE_OPERATIONS> => ({
  "runtimeProfiles.listActive": () => profiles.listActiveProfiles(),
  "runtimeProfiles.listRemovedSummaries": () => profiles.listRemovedSummaries(),
  "runtimeProfiles.planPatch": (input) =>
    profiles.planPatch(input).pipe(
      Effect.map((plan) => ({
        currentProfiles: plan.currentProfiles,
        nextProfiles: plan.nextProfiles,
        changed: plan.changed,
        createdProfileIds: plan.createdProfileIds,
        secretChangedProfileIds: [...plan.secretChangedProfileIds],
        removedProfiles: plan.removedProfiles,
        loginFolderChangedProfiles: plan.loginFolderChangedProfiles,
        defaultProfileMirrors: plan.defaultProfileMirrors,
      })),
    ),
  "usage.histories": identifyHistories,
  "usage.read": (input) => usageReport.read(input),
  "usage.resolveSources": ({ profiles: committed }) =>
    usageIndex
      .resolveSources(committed)
      .pipe(Effect.map((sources) => sources.map(toPublicUsageSource))),
  "usage.syncCommittedProfiles": ({ profiles: committed, commitSeq }) =>
    usageReport.syncCommittedProfiles(committed, isLatestCommit(commitSeq)),
});

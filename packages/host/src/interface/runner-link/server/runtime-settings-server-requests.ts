import type { USAGE_SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { HostRuntimeSettingsService } from "../../../application/runtimes/host-runtime-service";
import type { OperationHandlers } from "../runner-link-operations";

/** The server requests of the runtime settings services of a runner. */
export type RuntimeSettingsServerRequestHandlers = OperationHandlers<typeof USAGE_SERVER_REQUESTS>;

/**
 * The runner reads the latest profile commit after it resolved the Usage sources of a commit, so
 * the sources of an older save never replace the sources of a newer one.
 */
export const createRuntimeSettingsServerRequests = (
  runtime: Pick<HostRuntimeSettingsService, "latestProfileCommitSeq">,
  runnerId: string,
): RuntimeSettingsServerRequestHandlers => ({
  "usage.profileCommitSeqRead": () =>
    Effect.sync(() => ({ commitSeq: runtime.latestProfileCommitSeq(runnerId) })),
});

import type { Effect } from "effect";
import type { HostApprovalPolicy } from "../../../application/agent-sessions/host-approval-policy";
import type { UsageLimitAutoResumeService } from "../../../application/agent-sessions/usage-limit-auto-resume-service";

/** The workflow approval policy and the auto-resume after a usage limit of the runner. */
export type NodeRunnerSessionAutomation = {
  readonly approval: Pick<HostApprovalPolicy, "reply" | "shutdown">;
  readonly autoResume: Pick<
    UsageLimitAutoResumeService,
    "initialize" | "setEnabled" | "cancel" | "dispose" | "hasScheduled"
  >;
  /** The composer predictions of the runner. */
  readonly composerPredictions: {
    /** Reads the saved setting. It runs before the runtimes start, which read it. */
    readonly initialize: () => Effect.Effect<void>;
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void>;
    /** Stops the prediction requests before the runtimes stop. */
    readonly dispose: () => Effect.Effect<void>;
  };
};

import type { Effect } from "effect";
import type { HostApprovalPolicy } from "../../../application/agent-sessions/host-approval-policy";
import type { UsageLimitAutoResumeService } from "../../../application/agent-sessions/usage-limit-auto-resume-service";
import { createSessionAutomationCommandHandlers } from "../../commands/agent-session-live-command-handlers";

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

/** The client commands of the approval replies and the auto-resume, which run on the runner. */
export const createSessionAutomationRunnerCommands = ({
  approval,
  autoResume,
}: NodeRunnerSessionAutomation) => createSessionAutomationCommandHandlers(approval, autoResume);

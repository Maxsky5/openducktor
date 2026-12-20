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
};

/** The client commands of the approval replies and the auto-resume, which run on the runner. */
export const createSessionAutomationRunnerCommands = ({
  approval,
  autoResume,
}: NodeRunnerSessionAutomation) => createSessionAutomationCommandHandlers(approval, autoResume);

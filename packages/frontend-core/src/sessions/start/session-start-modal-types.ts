import type { GitTargetBranch, RuntimeKind } from "@openducktor/contracts";
import type { AgentModelSelection, AgentSessionStartMode } from "@openducktor/core";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { SessionStartExistingSessionOption } from "./session-start-types";
import type { SessionStartPostAction } from "./session-start-workflow";
import type { SessionStartKickoffInput } from "./session-start-kickoff";
import type {
  WorkflowLaunchActionId as SessionLaunchActionId,
  WorkflowRoleId as AgentRole,
} from "@openducktor/workflows";

export type SessionStartModalIntent = {
  taskWorkflow: import("@openducktor/workflows").TaskWorkflow;
  requestId?: string;
  kickoff?: SessionStartKickoffInput;
  /** True when the task has a session of any role, so its worktree must exist before a start. */
  hasSessions?: boolean;
  placement?: import("../../connection/runner-selection").TaskPlacement;
  taskId: string;
  role: AgentRole;
  launchActionId: SessionLaunchActionId;
  initialStartMode?: AgentSessionStartMode;
  existingSessionOptions?: SessionStartExistingSessionOption[];
  initialSourceSession?: AgentSessionIdentity | null;
  targetWorkingDirectory?: string | null;
  initialTargetBranch?: GitTargetBranch | null;
  initialTargetBranchError?: string | null;
  postStartAction: SessionStartPostAction;
  requestedRuntimeKind?: RuntimeKind | null;
  selectedModel?: AgentModelSelection | null;
};

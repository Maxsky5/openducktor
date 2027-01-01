import type { SessionWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { RuntimeProfileId } from "@openducktor/contracts";
import type { RuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import type { AgentSessionTranscriptState } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import type {
  AgentSessionIdentity,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentSessionActivityState } from "@openducktor/frontend-core/types/agent-session-activity";
import type { SelectedSessionRuntimeData } from "@openducktor/frontend-core/types/selected-session-runtime-data";

export type AgentStudioSelectedSessionState = {
  identity: AgentSessionIdentity | null;
  worktreeUnavailable?: SessionWorktreeIssue;
  /** The runtime profile of the session. Without it, the session uses the default profile. */
  runtimeProfileId?: RuntimeProfileId | undefined;
  handoffSource?: AgentSessionIdentity | undefined;
  activityState: AgentSessionActivityState | null;
  selectedModel: AgentSessionState["selectedModel"];
  loadedSession: AgentSessionState | null;
  runtimeData: SelectedSessionRuntimeData;
  runtimeReadiness: RuntimeReadiness;
  transcriptState: AgentSessionTranscriptState;
  sessionAuxiliaryError: string | null;
  preparation: { ready: boolean; error: string | null };
};

import type { RuntimeProfileId } from "@openducktor/contracts";
import type { AgentSessionScope } from "@openducktor/core";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";

export type AgentSessionTranscriptTarget = AgentSessionIdentity & {
  subagentId?: string;
  runtimeProfileId?: RuntimeProfileId | undefined;
  sessionScope?: AgentSessionScope | null;
};

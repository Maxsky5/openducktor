import type { AgentChatMessage } from "../types/agent-orchestrator";

/** True while the host did not report this sent message yet. */
export const isUnconfirmedUserMessage = ({ meta }: AgentChatMessage): boolean =>
  meta?.kind === "user" && meta.unconfirmed !== undefined;

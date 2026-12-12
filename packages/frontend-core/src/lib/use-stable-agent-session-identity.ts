import { useMemo } from "react";
import { type AgentSessionIdentityLike, toAgentSessionIdentity } from "./agent-session-identity";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";

export const useStableAgentSessionIdentity = (
  identity: AgentSessionIdentityLike | null | undefined,
): AgentSessionIdentity | null => {
  const runnerId = identity?.runnerId ?? null;
  const externalSessionId = identity?.externalSessionId ?? null;
  const runtimeKind = identity?.runtimeKind ?? null;
  const workingDirectory = identity?.workingDirectory ?? null;

  return useMemo(() => {
    if (
      runnerId === null ||
      externalSessionId === null ||
      runtimeKind === null ||
      workingDirectory === null
    ) {
      return null;
    }

    return toAgentSessionIdentity({
      runnerId,
      externalSessionId,
      runtimeKind,
      workingDirectory,
    });
  }, [runnerId, externalSessionId, runtimeKind, workingDirectory]);
};

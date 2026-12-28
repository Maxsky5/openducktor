import {
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
} from "@openducktor/contracts";
import { useHostCapability } from "../connection/use-host-capability";

export const useSessionMcpCapability = (): boolean => {
  const hasAgentAssets = useHostCapability(REMOTE_AGENT_ASSETS_CAPABILITY);
  const hasSessionMcp = useHostCapability(REMOTE_SESSION_MCP_CAPABILITY);
  return hasAgentAssets && hasSessionMcp;
};
